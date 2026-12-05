// The public links directory on Cloudflare Workers (free plan). One Durable Object holds the
// whole list, so a link published anywhere is listed for everyone at once. The rules are
// those of directory-core.mjs. Deploy with wrangler (see wrangler.toml next to this file).
import { createDirectory, createRateLimit, handle } from './directory-core.mjs';

export class LinksDirectory {
    constructor(state) {
        this.directory = createDirectory({
            load: async () => (await state.storage.get('entries')) || [],
            save: async (entries) => { await state.storage.put('entries', entries); }
        });
        this.allow = createRateLimit();
    }

    async fetch(request) {
        const url = new URL(request.url);
        const result = await handle(this.directory, this.allow, {
            method: request.method,
            path: url.pathname,
            address: request.headers.get('cf-connecting-ip') || '',
            bodyText: request.method === 'POST' ? await request.text() : ''
        });
        return new Response(JSON.stringify(result.body), {
            status: result.status,
            headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
        });
    }
}

export default {
    async fetch(request, env) {
        const id = env.LINKS.idFromName('all');
        return env.LINKS.get(id).fetch(request);
    }
};
