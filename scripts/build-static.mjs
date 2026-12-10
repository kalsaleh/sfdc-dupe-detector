import { cpSync, mkdirSync, rmSync } from "node:fs";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/js", { recursive: true });
mkdirSync("dist/css", { recursive: true });
cpSync("web/index.html", "dist/index.html");
cpSync("web/css", "dist/css", { recursive: true });
cpSync("web/js", "dist/js", { recursive: true });
console.log("Static site copied to dist/ (index.html, css, js).");
