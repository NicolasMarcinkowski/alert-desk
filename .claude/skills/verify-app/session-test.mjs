// Jeton de session LOCAL pour le compte de test, signé avec un secret jetable
// propre à ce serveur de test (jamais le secret du projet).
import { pathToFileURL } from "node:url";
const { encode } = await import(pathToFileURL(process.argv[2] + "/node_modules/@auth/core/jwt.js").href);
const token = { sub: "test-user-1", id: "test-user-1", email: "test@alert-desk.local", name: "Compte de test" };
process.stdout.write(await encode({ token, secret: process.env.TEST_SECRET, salt: "authjs.session-token", maxAge: 3600 }));
