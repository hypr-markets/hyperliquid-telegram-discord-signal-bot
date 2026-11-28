import { runApp } from "@hypr/desktop/main/index.ts";
import pkg from "../package.json";
import { signalApp } from "./app.ts";

runApp(signalApp, { repo: pkg.repository, version: pkg.version, homepage: pkg.homepage });
