import { useEffect } from "react";

import { startConsole } from "./page/start";
import { consoleMarkup } from "./markup";
import { language } from "./text";
import "./noc.css";

const page = { __html: consoleMarkup };

/** The whole page; page/start.js runs it once its markup is there. */
export function NocConsole() {
  useEffect(() => {
    document.documentElement.dataset.theme = "light";
    document.documentElement.lang = language;
    document.title = "NetVision";
    void startConsole();
  }, []);
  return <div className="noc" dangerouslySetInnerHTML={page} />;
}
