// Runs an Edge Function file locally on a chosen port (tests only):
//   deno run --allow-net --allow-env --allow-read tests/support/serve.ts <function/index.ts> <port>
// Edge Functions call Deno.serve(handler); this wraps it to listen on <port>.
const [file, portArg] = Deno.args;
const port = Number(portArg) || 8000;
const original = Deno.serve.bind(Deno);
// deno-lint-ignore no-explicit-any
(Deno as any).serve = (handler: any) => original({ port, hostname: '127.0.0.1', onListen: () => console.log(`${file} listening on ${port}`) }, handler);
await import(new URL(file, `file://${Deno.cwd()}/`).href);
