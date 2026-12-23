// The import page (#import): sites, KPIs and optional extras. The server checks
// each file; this page shows the result, asks its questions and opens the map.
import { ImportApi, ImportError, type Answers, type ImportFile, type ImportState, type Publish, type Question, type Section } from "./importApi";
import { checkText, doneText, errorText, fieldText, fileSummary, stepText } from "./importText";
import { byId, h, icon } from "./host";
import { announce } from "./panels";
import { count, t } from "./text";

const ACCEPT = ".csv,.txt,.tsv,.xlsx,.xlsm,.zip";
const POLL_MS = 1000;

interface Upload {
  file: File;
  section: Section;
  share: number;
  error?: string;
}

const SECTIONS: Array<{ id: Section; title: string; detail: string; drop: string; more: string }> = [
  { id: "sites", title: t("Sites and cells"), detail: t("Cell name, site, position, azimuth, band. CSV, Excel or ZIP."), drop: t("Drop your site files here, or choose files"), more: t("Add another site file") },
  { id: "kpi", title: t("KPIs"), detail: t("Hourly or daily exports, 4G and 5G. You can add several files."), drop: t("Drop your KPI files here, or choose files"), more: t("Add more KPI files") },
  { id: "extra", title: t("Anything else"), detail: t("Antenna settings: tilt, power, height, bandwidth."), drop: t("Drop files here, or choose files"), more: t("Add more files") },
];

export class ImportPage {
  private readonly root = byId("import-page");
  private state: ImportState | null = null;
  private uploads: Upload[] = [];
  private sending = false;
  private failure = "";
  private timer = 0;
  private drawn = "";
  /** Another network was loaded since this page opened: the map behind is out of date. */
  private changed = false;
  /** Choices made but not sent yet; the page is drawn again while files are checked. */
  private readonly choices = new Map<string, string>();
  private name = "";

  constructor(private readonly api: ImportApi, private readonly openMap: () => void) {
    window.addEventListener("hashchange", () => this.follow());
    this.follow();
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open() {
    if (window.location.hash === "#import") this.follow();
    else window.location.hash = "import";
  }

  close() {
    if (this.changed) return this.openMap();
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    this.follow();
    byId("btn-import").focus();
  }

  private follow() {
    const open = window.location.hash === "#import";
    if (open === this.isOpen) return;
    this.root.hidden = !open;
    document.querySelectorAll<HTMLElement>(".main-container, .time-slider-bar").forEach((el) => { el.inert = open; });
    window.clearTimeout(this.timer);
    if (!open) return;
    this.drawn = "";
    this.draw();
    this.root.querySelector<HTMLElement>("h2")?.focus();
    void this.refresh();
  }

  private async refresh() {
    window.clearTimeout(this.timer);
    try {
      const before = this.state?.publish?.state;
      this.state = await this.api.state();
      this.failure = "";
      const now = this.state.publish;
      if (before === "running" && now && now.state !== "running") {
        announce(this.publishTitle(now));
        if (now.state === "done") this.changed = true;
      }
    } catch (err) {
      this.failure = errorText(err instanceof ImportError ? err.message : "network");
    }
    this.draw();
    const busy = this.state?.publish?.state === "running" || this.state?.files.some((f) => f.state === "waiting" || f.state === "reading");
    if (this.isOpen && (busy || this.failure)) this.timer = window.setTimeout(() => void this.refresh(), POLL_MS);
  }

  /** Runs one change on the server, then shows the new state. */
  private async change(run: () => Promise<unknown>) {
    let failure = "";
    try {
      await run();
    } catch (err) {
      failure = errorText(err instanceof ImportError ? err.message : "network");
    }
    await this.refresh();
    if (!failure) return;
    this.failure = failure;
    this.draw();
  }

  private add(files: Iterable<File>, section: Section) {
    for (const file of files) this.uploads.push({ file, section, share: 0 });
    this.draw();
    void this.send();
  }

  /** One file at a time: several large ones together would only slow each other down. */
  private async send() {
    if (this.sending) return;
    this.sending = true;
    for (;;) {
      const next = this.uploads.find((u) => !u.error);
      if (!next) break;
      try {
        await this.api.upload(next.file, next.section, (share) => {
          next.share = share;
          this.draw();
        });
        this.uploads = this.uploads.filter((u) => u !== next);
      } catch (err) {
        next.error = errorText((err as Error).message);
      }
      await this.refresh();
    }
    this.sending = false;
  }

  private draw() {
    if (!this.isOpen) return;
    const picture = JSON.stringify([this.state, this.failure, this.uploads.map((u) => [u.file.name, u.section, Math.round(u.share * 100), u.error])]);
    if (picture === this.drawn) return;
    this.drawn = picture;
    const active = document.activeElement as HTMLElement | null;
    const key = active && this.root.contains(active) ? active.dataset.key : undefined;
    const files = this.state?.files ?? [];
    const running = this.state?.publish?.state === "running";
    const title = h("h2", { id: "import-title", tabindex: -1 }, t("Import data"));
    this.root.replaceChildren(h("div", { class: "import-body" },
      h("button", { type: "button", class: "import-back", "data-key": "back", onclick: () => this.close() }, icon("chevron_left"), t("Back to the map")),
      title,
      h("p", { class: "import-lead" }, t("Add your sites, then their KPIs. Your files stay on this computer.")),
      this.failure && h("p", { class: "import-problem", role: "alert" }, this.failure),
      ...SECTIONS.map((section, i) => this.section(section, i + 1, files, running)),
      this.footer(files, running),
    ));
    if (key) this.root.querySelector<HTMLElement>(`[data-key="${key}"]`)?.focus();
    else if (active && !active.isConnected) title.focus();
  }

  private section(section: (typeof SECTIONS)[number], number: number, all: ImportFile[], locked: boolean) {
    const files = all.filter((f) => f.section === section.id);
    const uploads = this.uploads.filter((u) => u.section === section.id);
    const kind = section.id === "kpi" ? "kpi" : "lists";
    const done = section.id === "extra"
      ? files.length > 0 && files.every((f) => f.state === "ready")
      : all.some((f) => f.kind === kind && f.state === "ready") && files.every((f) => f.state === "ready");
    return h("section", { class: "import-section", "aria-label": section.title },
      h("div", { class: `import-number${done ? " done" : ""}`, "aria-hidden": "true" }, done ? icon("check") : String(number)),
      h("div", { class: "import-content" },
        h("h3", {}, section.title, section.id === "extra" && h("span", { class: "import-optional" }, t("optional")), done && h("span", { class: "sr-only" }, t("Done"))),
        h("p", { class: "import-detail" }, section.detail),
        ...files.map((f) => this.file(f, locked)),
        ...uploads.map((u) => this.upload(u)),
        this.dropZone(section, files.length + uploads.length > 0, locked),
      ));
  }

  private dropZone(section: (typeof SECTIONS)[number], more: boolean, locked: boolean) {
    const input = h("input", { type: "file", multiple: true, accept: ACCEPT, class: "sr-only", "data-key": `add-${section.id}`, "data-section": section.id, disabled: locked, onchange: () => {
      this.add([...(input.files ?? [])], section.id);
      input.value = "";
    } });
    const zone = h("label", { class: `import-drop${more ? " more" : ""}${locked ? " locked" : ""}` }, input, icon("upload_file"), more ? section.more : section.drop);
    zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.toggle("over", !locked); });
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", (e) => {
      e.preventDefault();
      zone.classList.remove("over");
      if (!locked) this.add(e.dataTransfer?.files ?? [], section.id);
    });
    return zone;
  }

  private upload(upload: Upload) {
    const text = upload.error ?? (upload.share >= 1 ? t("Checking…") : t("Sending, {0}%", Math.round(upload.share * 100)));
    return h("div", { class: `import-file ${upload.error ? "refused" : "reading"}` },
      h("div", { class: "import-file-row" },
        h("strong", {}, upload.file.name), h("span", { class: "import-file-text" }, text),
        upload.error && h("button", { type: "button", class: "link-btn", onclick: () => { this.uploads = this.uploads.filter((u) => u !== upload); this.draw(); } }, t("Close"))),
    );
  }

  private file(file: ImportFile, locked: boolean) {
    const questions = file.state === "asking"
      ? file.reports.flatMap((r) => (r.questions?.length ? [this.questions(file, r.index, r.questions)] : [])) : [];
    return h("div", { class: `import-file ${file.state}` },
      h("div", { class: "import-file-row" },
        h("strong", {}, file.name),
        h("span", { class: "import-file-text" }, fileSummary(file)),
        h("button", { type: "button", class: "link-btn", "data-key": `remove-${file.id}`, "aria-label": t("Remove {0}", file.name), disabled: locked, onclick: () => void this.change(() => this.api.remove(file.id)) }, t("Remove"))),
      ...questions);
  }

  private questions(file: ImportFile, table: number, questions: Question[]) {
    const selects = questions.map((q) => {
      const key = `${file.id}-${table}-${q.kind}-${q.field}`;
      const select = h("select", { id: `q-${key}`, "data-key": key, onchange: () => { this.choices.set(key, select.value); } }, ...this.options(q));
      select.value = this.choices.get(key) ?? q.suggested ?? "";
      return { q, select };
    });
    const send = () => {
      const missing = selects.find(({ select }) => !select.value);
      if (missing) return missing.select.focus();
      const answers: Answers = { table, columns: {}, units: {} };
      for (const { q, select } of selects) {
        if (q.kind === "column") answers.columns![q.field] = select.value === "none" ? null : Number(select.value);
        else if (q.kind === "unit") answers.units![q.field] = select.value;
        else answers.date_order = select.value;
      }
      void this.change(() => this.api.answer(file.id, answers));
    };
    return h("div", { class: "import-questions" },
      ...selects.map(({ q, select }) => h("div", { class: "import-question" }, h("label", { for: select.id }, this.question(q)), select)),
      h("button", { type: "button", class: "btn-primary", "data-key": `confirm-${file.id}-${table}`, onclick: send }, t("Confirm")));
  }

  private question(q: Question): string {
    if (q.kind === "column") return t("Which column is the {0}?", fieldText(q.field));
    if (q.kind === "unit") return t("What is the unit of “{0}”?", q.header ?? fieldText(q.field));
    return t("How is the date {0} written?", q.sample ?? "");
  }

  private options(q: Question) {
    const option = (value: string, text: string) => h("option", { value }, text);
    if (q.kind === "date_order") return [option("", t("Choose…")), option("dmy", t("Day, month, year")), option("mdy", t("Month, day, year"))];
    const options = (q.options ?? []).map((o) => (typeof o === "string" ? option(o, o) : option(String(o.column), o.sample ? `${o.header} (${o.sample})` : o.header)));
    if (q.kind === "unit") return options;
    const needed = q.field === "time" || q.field === "cell" || q.field === "prb";
    return [option("", t("Choose…")), ...options, ...(needed ? [] : [option("none", t("Not in this file"))])];
  }

  private async useSynthetic() {
    await this.change(async () => {
      const network = (await this.api.networks()).find((n) => n.is_synthetic);
      if (!network) throw new ImportError("no_synthetic");
      if (network.active) return this.close();
      await this.api.activate(network.dataset_revision);
      this.openMap();
    });
  }

  private publishTitle(p: Publish): string {
    if (p.state === "done") return t("{0} is ready.", p.name || t("My network"));
    if (p.state === "blocked") return t("These files cannot make a reliable network yet.");
    return t("The network could not be prepared.");
  }

  private footer(files: ImportFile[], running: boolean) {
    const publish = this.state?.publish;
    const parts: Array<Node | false | null | undefined> = [];
    if (publish?.state === "running") {
      const share = Math.round((publish.progress ?? 0) * 100);
      parts.push(h("div", { class: "import-result" }, h("p", {}, stepText(publish)),
        h("div", { class: "progress-bar", role: "progressbar", "aria-label": stepText(publish), "aria-valuenow": share, "aria-valuemin": 0, "aria-valuemax": 100 }, h("div", { class: "progress-fill", style: `width:${share}%` }))));
    } else if (publish) parts.push(this.result(publish));
    const done = publish?.state === "done";
    const input = h("input", { type: "text", id: "network-name-input", class: "action-input", maxlength: 80, "data-key": "name", placeholder: t("My network"), oninput: () => { this.name = input.value; } });
    input.value = this.name || publish?.name || "";
    const clear = files.length > 0 && !running && h("button", { type: "button", class: "link-btn", "data-key": "clear", onclick: () => void this.change(() => this.api.removeAll()) }, t("Remove every file"));
    return h("div", { class: "import-footer" }, ...parts,
      !running && h("div", { class: "import-name" }, h("label", { for: "network-name-input" }, t("Name of this network")), input),
      h("div", { class: "import-actions" },
        h("div", { class: "import-links" }, !running && h("button", { type: "button", class: "link-btn", "data-key": "synthetic", onclick: () => void this.useSynthetic() }, t("Use the synthetic network instead")), clear),
        h("div", { class: "import-buttons" },
          h("button", { type: "button", class: done ? "btn-secondary" : "btn-primary", id: "import-prepare", "data-key": "prepare", disabled: running || this.uploads.some((u) => !u.error) || !this.state?.ready, onclick: () => void this.change(() => this.api.publish(this.name || publish?.name || t("My network"))) }, t(done ? "Prepare again" : "Prepare the network")),
          done && h("button", { type: "button", class: "btn-primary", id: "import-open", "data-key": "open", onclick: () => this.openMap() }, t("Open the map")),
        )));
  }

  private result(publish: Publish) {
    const checks = publish.checks ?? [];
    const notes = checks.filter((c) => c.status !== "pass");
    const passed = checks.length - notes.length;
    return h("div", { class: `import-result ${publish.state}` },
      h("h3", {}, this.publishTitle(publish)),
      publish.state === "failed" && h("p", {}, errorText(publish.error)),
      publish.state === "done" && h("p", {}, doneText(publish)),
      notes.length > 0 && h("ul", { class: "import-checks" }, ...[...notes].sort((a, b) => Number(b.status === "fail") - Number(a.status === "fail")).map((c) => h("li", { class: c.status }, checkText(c)))),
      passed > 0 && h("p", { class: "import-detail" }, t("{0} of {1} quality checks passed without a remark.", passed, checks.length)),
      publish.state === "done" && Boolean(publish.bands_to_confirm?.length) && this.bands(publish),
    );
  }

  private bands(publish: Publish) {
    const selects = publish.bands_to_confirm!.map((b, i) => {
      const key = `band-${b.tech}:${b.letter}`;
      const select = h("select", { id: `band-${i}`, "data-key": key, onchange: () => { this.choices.set(key, select.value); } },
        h("option", { value: "" }, t("I don’t know")), ...(this.state?.bands ?? []).map((name) => h("option", { value: name }, name)));
      select.value = this.choices.get(key) ?? "";
      return { b, select };
    });
    const send = () => void this.change(async () => {
      const chosen = selects.filter(({ select }) => select.value);
      if (!chosen.length) return;
      await this.api.bands(Object.fromEntries(chosen.map(({ b, select }) => [`${b.tech}:${b.letter}`, select.value])));
      await this.api.publish(publish.name ?? "");
    });
    return h("div", { class: "import-questions" },
      h("p", {}, t("Your files do not give the band of these cells. If you know it, choose it:")),
      ...selects.map(({ b, select }) => h("div", { class: "import-question" }, h("label", { for: select.id }, t("{0} cells with the letter “{1}” ({2})", count(b.cells), b.letter, b.tech)), select)),
      h("button", { type: "button", class: "btn-secondary", "data-key": "bands", onclick: send }, t("Use these bands")));
  }
}
