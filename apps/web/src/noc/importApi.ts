// The import service (apps/api/smart_capex_api/import_routes.py).
export type FileState = "waiting" | "reading" | "asking" | "ready" | "refused";
export type Section = "sites" | "kpi" | "extra";

export interface Question {
  kind: "column" | "unit" | "date_order";
  field: string;
  header?: string;
  sample?: string;
  options?: Array<string | { column: number; header: string; sample: string | null }>;
  suggested?: string;
}

export interface Report {
  kind: "kpi" | "cells" | "sites" | "ignored";
  index: number;
  table?: string;
  technology?: string | null;
  questions?: Question[];
  rows?: { read: number; bad_time: number; no_cell: number; kept: number };
  values?: Record<string, { missing: number; unreadable: number; impossible: number }>;
  cells?: number;
  days?: number;
  counts?: Record<string, number>;
}

export interface ImportFile {
  id: string;
  name: string;
  section: Section;
  size: number;
  state: FileState;
  error?: string | null;
  kind?: "kpi" | "lists";
  reports: Report[];
}

export interface Check {
  code: string;
  status: "pass" | "warn" | "fail";
  count: number;
  of: number;
  field?: string;
}

export interface Publish {
  state: "running" | "blocked" | "done" | "failed";
  step?: "busy_hours" | "network" | "loading";
  progress?: number;
  name?: string;
  error?: string;
  checks?: Check[];
  bands_to_confirm?: Array<{ tech: string; letter: string; cells: number }>;
  cells?: number;
  sites?: number;
  first?: string;
  last?: string;
  days_used?: number;
}

export interface ImportState {
  files: ImportFile[];
  ready: boolean;
  publish: Publish | null;
  bands: string[];
}

export interface Network {
  dataset_revision: string;
  is_synthetic: boolean;
  period_start: string;
  period_end: string;
  name: string | null;
  cells: number;
  active: boolean;
}

export interface Answers {
  table: number;
  columns?: Record<string, number | null>;
  units?: Record<string, string>;
  date_order?: string;
}

/** The code the service gives for a refusal, such as "disk_full". */
export class ImportError extends Error {}

export class ImportApi {
  private readonly base: string;

  constructor(apiUrl: string) {
    this.base = `${apiUrl}/v1/import`;
  }

  private async send<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(this.base + path, {
      method,
      headers: { "X-NetVision": "1", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const detail = ((await response.json().catch(() => null)) as { detail?: unknown } | null)?.detail;
      throw new ImportError(typeof detail === "string" ? detail : `HTTP ${response.status}`);
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  state = () => this.send<ImportState>("GET", "/state");
  networks = () => this.send<Network[]>("GET", "/networks");
  activate = (dataset_revision: string) => this.send<unknown>("POST", "/networks/active", { dataset_revision });
  answer = (id: string, answers: Answers) => this.send<unknown>("POST", `/files/${id}/answers`, answers);
  remove = (id: string) => this.send<void>("DELETE", `/files/${id}`);
  removeAll = () => this.send<void>("DELETE", "/files");
  bands = (bands: Record<string, string>) => this.send<unknown>("POST", "/bands", { bands });
  publish = (name: string) => this.send<Publish>("POST", "/publish", { name });

  /** XMLHttpRequest: fetch does not tell how much of a large file has been sent. */
  upload(file: File, section: Section, progress: (share: number) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("PUT", `${this.base}/files?section=${section}&name=${encodeURIComponent(file.name)}`);
      request.setRequestHeader("X-NetVision", "1");
      request.setRequestHeader("Content-Type", "application/octet-stream");
      request.upload.onprogress = (e) => progress(e.lengthComputable ? e.loaded / e.total : 0);
      request.onerror = () => reject(new ImportError("network"));
      request.onload = () => {
        if (request.status < 300) return resolve();
        let code = request.status === 413 ? "too_large" : `HTTP ${request.status}`;
        try {
          const { detail } = JSON.parse(request.responseText) as { detail?: unknown };
          if (typeof detail === "string") code = detail;
        } catch {
          // Not an answer of the service: the status says enough.
        }
        reject(new ImportError(code));
      };
      request.send(file);
    });
  }
}
