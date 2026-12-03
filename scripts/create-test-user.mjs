import { createLocalSession } from "./fixtures/local-session.mjs";

if (process.argv.length > 2) throw new Error("This fixture accepts no arguments and uses local D1");
console.log(JSON.stringify(createLocalSession()));
