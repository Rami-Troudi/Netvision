import { useEffect } from "react";

import { startConsole } from "./console";
import { consoleMarkup } from "./markup";
import "./noc.css";

const page = { __html: consoleMarkup };

/** NetVision's NOC Live Operations Console. It is light only, whatever theme the map workspace uses. */
export function NocConsole() {
  useEffect(() => {
    document.documentElement.dataset.theme = "light";
    document.documentElement.lang = "en";
    document.title = "NetVision | NOC Live Operations Console";
    void startConsole();
  }, []);
  return <div className="noc" dangerouslySetInnerHTML={page} />;
}
