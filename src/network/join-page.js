// The page a session link opens when it is pasted into a web browser: proof that the
// link really reaches this device, and what to do with it. No script, no data beyond the
// code. Pure: the server only sends what this returns.

// Only letters and digits survive, at most 12: the code is the one value copied from the
// request into the page, so it can never carry markup.
function cleanCode(raw) {
    return String(raw || '').replace(/[^A-Z0-9]/gi, '').slice(0, 12);
}

function renderJoinPage(rawCode) {
    const code = cleanCode(rawCode);
    return {
        headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            'Cache-Control': 'no-store'
        },
        html: `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Lab show</title>
<style>body{font-family:system-ui,Segoe UI,Tahoma,sans-serif;background:#050707;color:#eef3f2;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px}
main{max-width:520px;background:#0d1415;border:1px solid #1f3436;border-radius:14px;padding:24px;line-height:1.8}
code{direction:ltr;display:inline-block;color:#9db24d;font-size:1.3rem;letter-spacing:3px}p[dir=ltr]{text-align:left}</style></head>
<body><main><h1>Lab show</h1>
<p>هذا رابط جلسة على جهاز يعمل الآن. افتح تطبيق Lab show والصق هذا الرابط كاملاً مع الرمز <code>${code}</code>.</p>
<p dir="ltr">This link points to a device running a Lab show session right now. Open the Lab show app and paste this whole link with the code <code>${code}</code>.</p>
</main></body></html>`
    };
}

module.exports = { renderJoinPage, cleanCode };
