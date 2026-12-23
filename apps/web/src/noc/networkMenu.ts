// The network shown on the map, named in the header, and the others that can be opened.
import type { ImportApi, Network } from "./importApi";
import { byId, h } from "./host";
import { installPopover } from "./panels";
import { count, longDate, t } from "./text";

export const networkName = (n: Pick<Network, "is_synthetic" | "name">) => (n.is_synthetic ? t("Synthetic network") : n.name || t("My network"));

export class NetworkMenu {
  constructor(private readonly api: ImportApi, private readonly fail: (message: string) => void) {
    installPopover("btn-network", "network-menu", () => void this.refresh());
    void this.refresh();
  }

  async refresh() {
    let networks: Network[];
    try {
      networks = await this.api.networks();
    } catch {
      byId("network-list").replaceChildren(h("div", { class: "menu-note" }, t("The list of networks is not available.")));
      return;
    }
    const active = networks.find((n) => n.active);
    if (active) {
      byId("network-name").textContent = networkName(active);
      byId("btn-network").setAttribute("aria-label", t("Network: {0}", networkName(active)));
    }
    byId("network-list").replaceChildren(...(networks.length ? networks.map((n) => this.row(n)) : [h("div", { class: "menu-note" }, t("No network yet."))]));
  }

  private row(n: Network) {
    const open = async () => {
      if (n.active) return;
      try {
        await this.api.activate(n.dataset_revision);
        window.location.reload();
      } catch {
        this.fail(t("This network could not be opened."));
      }
    };
    return h("button", { type: "button", class: "menu-item network-item", "aria-current": n.active ? "true" : null, onclick: () => void open() },
      h("span", {}, h("strong", {}, networkName(n)), h("span", { class: "network-period" }, t("{0} cells, {1} to {2}", count(n.cells), longDate(n.period_start), longDate(n.period_end)))),
      n.active && h("span", { class: "menu-detail" }, t("On the map")));
  }
}
