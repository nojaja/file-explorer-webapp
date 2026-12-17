// Express 4 and express-session read DEBUG when their modules are loaded.
// Keep other debug namespaces enabled when requested.
if (process.env.DEBUG) {
  process.env.DEBUG += ',-express:router,-express:router:*,-express-session';
}
