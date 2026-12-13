// Minimal Chrome DevTools Protocol helper used for local UI checks.
// Usage: node tools/cdp.mjs "location.hash = '#/catalog'" [screenshot.png]
const port = Number(process.env.CDP_PORT ?? 9222);
const expression = process.argv[2] ?? "location.hash";
const screenshot = process.argv[3];

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const wantOverlay = process.env.CDP_TARGET === "overlay";
const page =
  targets.find(
    (target) =>
      target.type === "page" &&
      target.url.includes("localhost:1420") &&
      target.url.includes("player-overlay") === wantOverlay,
  ) ??
  targets.find((target) => target.type === "page");

if (!page) {
  console.error("CDP: no page target", targets);
  process.exit(1);
}

const socket = new WebSocket(page.webSocketDebuggerUrl);
let counter = 0;
const pending = new Map();

socket.addEventListener("message", (event) => {
  try {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  } catch {
    /* ignore non-JSON frames */
  }
});

await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});

const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++counter;
    pending.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });

await send("Runtime.enable");
const evaluated = await send("Runtime.evaluate", {
  expression,
  awaitPromise: true,
  returnByValue: true,
  userGesture: true,
});

if (evaluated.result?.exceptionDetails) {
  console.error("CDP exception:", JSON.stringify(evaluated.result.exceptionDetails, null, 2));
} else {
  const value = evaluated.result?.result?.value;
  console.log(value === undefined ? "ok" : typeof value === "string" ? value : JSON.stringify(value, null, 2));
}

if (screenshot) {
  await send("Page.enable");
  const shot = await send("Page.captureScreenshot", { format: "png" });
  const { writeFileSync } = await import("node:fs");
  writeFileSync(screenshot, Buffer.from(shot.result.data, "base64"));
  console.log("screenshot:", screenshot);
}

socket.close();
