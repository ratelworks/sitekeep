import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./app/App";
import { AuthProvider, startSessionCheck } from "./app/context/auth";
import { QueryProvider } from "./app/providers/QueryProvider";
import { AskProvider } from "./shared/ui/Ask";
import { Toaster } from "./shared/ui/Toast";
import { initI18n, preloadRememberedLanguage } from "./i18n";
import { loadEnabledModules } from "./app/modules";
import "@fontsource-variable/inter";
import "material-symbols/outlined.css";
import "./styles.css";
import "./theme.css";
import "./theme-dark.css";
import "./theme-cask.css";
import "./touch.css";
import { startTheme } from "./shared/lib/theme";
// 4D / 5D panels (Planning, Cost modules) style with these classes.
import "./sim.css";

// The session check starts now, beside the module list and the texts (#206 "Load time"): they used to
// run one after the other before the first paint.
startSessionCheck();
startTheme();
preloadRememberedLanguage();
// `?embed=1`: a page shown inside another one (the model viewer's 2D/3D split view) without the menus.
if (new URLSearchParams(window.location.search).get("embed") === "1") document.documentElement.classList.add("embed");

/**
 * The modules the server runs, then the texts (with theirs): the remembered language is loaded before
 * the first render, so nothing flashes in English. Until then index.html's skeleton shows.
 * Not a top-level await: this module shares its chunk with the app (vite.config.ts), and a dynamic
 * import of a module in that chunk (the shared package's Turkish texts) would wait for this module
 * to finish evaluating, which would wait for the import: the page would never start.
 */
async function start() {
  await loadEnabledModules();
  await initI18n();
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <QueryProvider>
        <BrowserRouter>
          <AuthProvider>
            <AskProvider>
              <App />
              <Toaster />
            </AskProvider>
          </AuthProvider>
        </BrowserRouter>
      </QueryProvider>
    </React.StrictMode>,
  );
}

void start();
