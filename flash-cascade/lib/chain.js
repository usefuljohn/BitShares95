/*
 * BitShares JSON-RPC over one WebSocket, shared by every dashboard panel. Tries each node in
 * order, reconnects on the next call after a drop, and reports connection changes via onStatus.
 *
 * Inside the BitShares Workstation desktop (shared/b95-bridge.js loaded, page embedded), calls go through
 * the desktop's node connection instead, and onStatus follows the desktop's node.
 *
 * Browser only: exposes window.Chain.
 */
(function () {
    "use strict";

    const DEAL_PAGE_SIZE = 100; // the node caps a page at 101
    const OBJECT_BATCH = 50;
    const BRIDGE_WAIT_MS = 15000; // how long a call waits for the desktop's node to come online

    const bridge = window.B95 && window.B95.embedded ? window.B95 : null;

    class RPC {
        constructor(nodes, onStatus = () => {}) {
            Object.assign(this, { nodes, onStatus, ws: null, url: null, nextId: 1, pending: {}, connecting: null, shared: !!bridge });
            if (bridge) this.followDesktop();
        }

        // Desktop mode: mirror the desktop's node status, which it re-sends every few seconds.
        followDesktop() {
            this.online = false;
            this.waiters = [];
            bridge.onContext(({ node }) => {
                const online = !!node && node.status === "online", url = online ? node.url || null : null;
                if (online === this.online && url === this.url) return;
                this.online = online; this.url = url;
                this.onStatus(online, url);
                if (online) this.waiters.splice(0).forEach((w) => w());
            });
        }

        // Resolves with the node URL once connected; concurrent callers share one attempt.
        connect() {
            if (bridge) return this.waitForDesktop();
            if (!this.connecting) {
                this.connecting = (async () => {
                    for (const url of this.nodes) {
                        try {
                            await this.open(url);
                            this.url = url;
                            this.onStatus(true, url);
                            return url;
                        } catch (e) {
                            console.warn(`${url} unavailable`, e);
                        }
                    }
                    this.onStatus(false);
                    throw new Error("Could not connect to any BitShares node");
                })().finally(() => { this.connecting = null; });
            }
            return this.connecting;
        }

        waitForDesktop() {
            if (this.online) return Promise.resolve(this.url);
            return new Promise((resolve, reject) => {
                const done = () => { clearTimeout(timer); resolve(this.url); };
                const timer = setTimeout(() => {
                    this.waiters = this.waiters.filter((w) => w !== done);
                    reject(new Error("The BitShares Workstation desktop's node is offline"));
                }, BRIDGE_WAIT_MS);
                this.waiters.push(done);
            });
        }

        open(url) {
            return new Promise((resolve, reject) => {
                const ws = new WebSocket(url), timer = setTimeout(() => { ws.close(); reject(new Error("timeout")); }, 10000);
                ws.onopen = () => { clearTimeout(timer); this.ws = ws; resolve(); };
                ws.onerror = (err) => { clearTimeout(timer); reject(err); };
                ws.onclose = () => {
                    if (this.ws !== ws) return;
                    this.ws = null; this.onStatus(false);
                    for (const p of Object.values(this.pending)) p.reject(new Error("connection closed"));
                    this.pending = {};
                };
                ws.onmessage = ({ data: raw }) => {
                    const data = JSON.parse(raw), p = this.pending[data.id];
                    if (!p) return;
                    delete this.pending[data.id];
                    data.error ? p.reject(new Error(data.error.message || JSON.stringify(data.error))) : p.resolve(data.result);
                };
            });
        }

        async call(method, params) {
            if (bridge) {
                if (!this.online) await this.waitForDesktop();
                return bridge.rpc(method, params);
            }
            if (!this.ws || this.ws.readyState !== WebSocket.OPEN) await this.connect();
            return new Promise((resolve, reject) => {
                const id = this.nextId++;
                this.pending[id] = { resolve, reject };
                this.ws.send(JSON.stringify({ method, params, jsonrpc: "2.0", id }));
            });
        }

        async getAccount(nameOrId) {
            const acc = /^1\.2\.\d+$/.test(nameOrId)
                ? (await this.call("get_objects", [[nameOrId]]))[0]
                : await this.call("get_account_by_name", [nameOrId]);
            if (!acc || !acc.id) throw new Error(`Could not find BitShares account '${nameOrId}'`);
            return acc;
        }

        // All of the account's credit deals, paged by deal ID (start_id is inclusive).
        async getCreditDeals(accountId) {
            const deals = [];
            for (let startId = null; ;) {
                const raw = (await this.call("get_credit_deals_by_borrower", [accountId, DEAL_PAGE_SIZE, ...(startId ? [startId] : [])])) || [];
                deals.push(...raw.filter((d) => d.id !== startId));
                if (raw.length < DEAL_PAGE_SIZE) return deals;
                startId = raw[raw.length - 1].id;
            }
        }

        // Objects in request order (null where missing), in batches of OBJECT_BATCH.
        async getObjects(ids) {
            const batches = [];
            for (let i = 0; i < ids.length; i += OBJECT_BATCH) batches.push(this.call("get_objects", [ids.slice(i, i + OBJECT_BATCH)]));
            return (await Promise.all(batches)).flat().map((o) => o || null);
        }
    }

    window.Chain = { RPC };
})();
