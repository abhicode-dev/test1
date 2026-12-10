// MUST be the first import of the STDIO entry point.
// In STDIO transport, stdout carries JSON-RPC frames only. Any console.log from the app
// (db.js logs on load, for example) would corrupt the protocol stream, so all console
// output is redirected to stderr. Set MCP_STDIO_DISABLE_GUARD=1 only to demonstrate the
// pollution failure in the transport tests.
if (process.env.MCP_STDIO_DISABLE_GUARD !== '1') {
  const toStderr = (...args) => process.stderr.write(`${args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`);
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
  console.warn = toStderr;
}
export const STDIO_GUARD_ACTIVE = process.env.MCP_STDIO_DISABLE_GUARD !== '1';
