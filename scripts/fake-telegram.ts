/**
 * A fake Telegram Bot API for local dev: logs every call and answers ok.
 * Run `bun scripts/fake-telegram.ts` and set TELEGRAM_API=http://127.0.0.1:8099.
 */
let next = 1000;
Bun.serve({
  port: Number(process.env.PORT ?? 8099),
  hostname: "127.0.0.1",
  async fetch(request) {
    const method = new URL(request.url).pathname.split("/").pop();
    const body = await request.text();
    console.log(JSON.stringify({ at: new Date().toISOString(), method, body: body ? JSON.parse(body) : null }));
    return Response.json({ ok: true, result: method === "sendMessage" ? { message_id: next++ } : true });
  },
});
console.log("fake Telegram on 8099");
