import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  ListFilter,
  ArrowUpDown,
  Check,
  ChevronRight,
  CloudDownload,
  Globe2,
  Layers3,
  LoaderCircle,
  Moon,
  Network,
  RefreshCw,
  Search,
  Server,
  Settings2,
  Sun,
  X,
} from "lucide-react";
import "./style.css";

type NodeRow = {
  id: string;
  name: string;
  transport: string;
  region: string;
  source: string;
  protocol: string;
  ms?: number | null;
  enabled: boolean;
  reason: string | null;
};
type Data = {
  pairs?: Record<string, string>;
  nodes: NodeRow[];
  active?: string;
  selector?: string;
  revision?: string;
  section: string;
  error?: string;
};
const MANUAL = "@manual";
type Policy = { hours: number; countries: string; exclude: string };
type Source = {
  policy?: Policy;
  status?: { checked: number; error?: string | null };
  manual?: boolean;
  name: string;
  count: number;
  updated: number;
  usage: {
    upload?: number;
    download?: number;
    total?: number;
    expire?: number;
  };
};
declare global {
  interface Window {
    hubSelector?: {
      apply: (
        name: string,
        ids: string,
        revision: string,
      ) => Promise<{ token: string; seconds: number }>;
      confirmApply: (token: string) => Promise<{ ok: boolean }>;
      revertApply: (token: string) => Promise<{ ok: boolean }>;
      start: (
        id: string,
        revision: string,
      ) => Promise<{ token: string; seconds: number }>;
      batch: (
        ids: string,
        revision: string,
      ) => Promise<{ delays?: (number | null)[]; error?: string }>;
      test: (id: string, revision: string) => Promise<{ ms: number }>;
      confirm: (token: string) => Promise<{ ok: boolean }>;
      rollback: (token: string) => Promise<{ ok: boolean }>;
    };
    hubSources?: {
      policy: (
        name: string,
        hours: number,
        countries: string,
        exclude: string,
      ) => Promise<Policy>;
      addKeys: (keys: string) => Promise<Source>;
      removeKey: (id: string) => Promise<{ count: number }>;
      validate: (
        name: string,
        ids: string,
        revision: string,
      ) => Promise<{ accepted: number; skipped: string[]; error?: string }>;

      list: () => Promise<{ sources: Source[] }>;
      read: (name: string) => Promise<Data>;
      save: (name: string, url: string) => Promise<Source>;
      refresh: (name: string) => Promise<Source & { error?: string }>;
      remove: (name: string) => Promise<{ removed: boolean }>;
    };
    podkopPreview?: (url: string) => Promise<Data>;
    podkopRead?: () => Promise<Data>;
  }
}
const read = window.podkopRead;
const demo = !read;
function flag(code: string) {
  return code.length === 2 ? (
    String.fromCodePoint(...[...code].map((c) => 127397 + c.charCodeAt(0)))
  ) : (
    <Globe2 size={18} />
  );
}
function App() {
  const [en, language] = useState(
    document.documentElement.lang.startsWith("en"),
  );
  const t = (ru: string, eng: string) => (en ? eng : ru);
  const [dark, theme] = useState(
    matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const [data, set] = useState<Data>({ nodes: [], section: "main" });
  const [busy, loading] = useState(true),
    [error, fail] = useState(""),
    [page, go] = useState(0);
  const [q, query] = useState(""),
    [region, country] = useState(""),
    [type, transport] = useState(""),
    [source, provider] = useState(""),
    [state, status] = useState("");
  const [sort, order] = useState(0),
    [manual, select] = useState(""),
    [changes, edit] = useState<Record<string, boolean>>({}),
    [preview, show] = useState(false);
  const [append, setAppend] = useState("");
  const [imported, record] = useState<NodeRow[] | null>(null);
  const stop = useRef(false);
  const [scan, setScan] = useState<{
    done: number;
    total: number;
    ok: number;
    errors: number;
    running: boolean;
  } | null>(null);
  async function pingAll() {
    if (!selector || !data.revision || busy || trial) return;
    stop.current = false;
    loading(true);
    problem(false);
    const stats = {
      done: 0,
      total: data.nodes.length,
      ok: 0,
      errors: 0,
      running: true,
    };
    setScan({ ...stats });
    try {
      while (stats.done < stats.total && !stop.current) {
        const nodes = data.nodes.slice(stats.done, stats.done + 6);
        const { delays, error } = await selector.batch(
          nodes.map((n) => n.id).join(","),
          data.revision,
        );
        if (!delays || delays.length !== nodes.length) {
          problem(error || true);
          break;
        }
        const results = new Map(nodes.map((n, i) => [n.id, delays[i]]));
        set((prev) => ({
          ...prev,
          nodes: prev.nodes.map((n) =>
            results.has(n.id) ? { ...n, ms: results.get(n.id) } : n,
          ),
        }));
        stats.done += nodes.length;
        stats.ok += delays.filter((ms) => ms != null && ms > 0).length;
        stats.errors += delays.filter((ms) => ms == null).length;
        setScan({ ...stats });
      }
    } catch {
      problem(true);
    } finally {
      setScan({ ...stats, running: false });
      loading(false);
    }
  }
  async function refresh() {
    setScan(null);
    loading(true);
    fail("");
    try {
      const result: Data = read
        ? await read()
        : await (await fetch("./demo.json")).json();
      if (!result.nodes) throw Error();
      set({
        ...result,
        nodes: result.nodes.map((n) => ({
          ...n,
          source: n.source || "Podkop",
          enabled: read ? true : n.enabled,
        })),
      });
    } catch (e) {
      fail(String(e).match(/403|denied/i) ? "access" : "rpc");
    } finally {
      loading(false);
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: initial snapshot
  useEffect(() => {
    void refresh();
    if (window.hubSources)
      void window.hubSources
        .list()
        .then((r) => setSaved(r.sources ?? []))
        .catch(() => setSourceError(true));
  }, []);
  const [count, sourceCount] = useState(0);
  const [saved, setSaved] = useState<Source[]>([]);
  const [sourceError, setSourceError] = useState<boolean | string>(false);
  const api = window.hubSources;
  async function manage(action?: "save" | "remove", name = "", url = "") {
    if (!api) return;
    setSourceError(false);
    loading(true);
    try {
      if (
        action === "remove" &&
        !confirm(
          t("Удалить сохранённую подписку ", "Remove saved source ") +
            name +
            "?",
        )
      )
        return;
      if (action) {
        const result = await api[action](name, url);
        if (!result || "error" in result) throw Error();
      }
      const result = await api.list();
      if (!result.sources) throw Error();
      setSaved(result.sources);
    } catch {
      setSourceError(true);
    } finally {
      loading(false);
    }
  }
  const [sync, setSync] = useState<{
    name: string;
    nodes: NodeRow[];
    pairs: Record<string, string>;
  } | null>(null);
  const [notice, notify] = useState("");
  async function pullSource(name = append) {
    if (!api || busy) return;
    if (
      (diff || manual || (!append && imported)) &&
      !confirm(
        t(
          "Сбросить текущий предпросмотр после обновления?",
          "Discard the current preview after refreshing?",
        ),
      )
    )
      return;
    loading(true);
    setSourceError(false);
    fail("");
    notify("");
    try {
      const { sources } = await api.list();
      if (!sources) throw Error();
      const feeds = sources.filter((s) => !s.manual);
      if (!name && feeds.length !== 1) {
        setSaved(sources);
        go(1);
        return;
      }
      const sourceName = name || feeds[0].name;
      const previous =
        catalog[sourceName] ?? (await api.read(sourceName)).nodes;
      setProgress(t("Загрузка подписки…", "Downloading subscription…"));
      const item = await api.refresh(sourceName);
      if (item?.error) {
        setSourceError(item.error);
        return;
      }
      if (!item?.count || !item.name) throw Error();
      const fresh = await api.read(sourceName);
      if (!fresh.nodes?.length) throw Error();
      const pairs = fresh.pairs ?? {};
      const current = new Set(fresh.nodes.map((n) => n.id));
      const stale = previous.filter(
        (n) => old.has(n.id) && !current.has(n.id),
      ).length;
      const updates = fresh.nodes.filter(
        (n) => old.has(pairs[n.id]) && !old.has(n.id),
      );
      cancel();
      catalogSet((prev) => ({ ...prev, [sourceName]: fresh.nodes }));
      go(0);
      notify(
        t(
          `${sourceName} обновлена · ${fresh.nodes.length}. Ручные ключи сохранены.`,
          `${sourceName} refreshed · ${fresh.nodes.length}. Manual keys kept.`,
        ) +
          (stale
            ? t(
                ` Старых записей в URLTest: ${stale}.`,
                ` Older URLTest entries: ${stale}.`,
              )
            : ""),
      );
      if (updates.length) await prepare(updates, sourceName, pairs);
      setSaved((await api.list()).sources ?? sources);
    } catch {
      setSourceError(true);
    } finally {
      loading(false);
      setProgress("");
    }
  }
  const manualTitle = t("Ручные ключи", "Manual keys");
  const [progress, setProgress] = useState("");
  const [skipped, skip] = useState<NodeRow[]>([]);
  const [catalog, catalogSet] = useState<Record<string, NodeRow[]>>({});
  useEffect(() => {
    let cancelled = false;
    async function readAll() {
      if (!api) return;
      for (const item of saved) {
        if (cancelled) return;
        try {
          const data = await api.read(item.name);
          if (!data.nodes) throw Error();
          if (!cancelled)
            catalogSet((prev) => ({ ...prev, [item.name]: data.nodes }));
        } catch {
          if (!cancelled) setSourceError(true);
        }
      }
    }
    void readAll();
    return () => {
      cancelled = true;
    };
  }, [saved]);
  async function changeKeys(field?: HTMLTextAreaElement, id?: string) {
    if (!api || busy) return;
    if (
      id &&
      !confirm(
        t(
          "Удалить из ручного списка? Группа Podkop не изменится.",
          "Remove from manual keys? Podkop will stay unchanged.",
        ),
      )
    )
      return;
    loading(true);
    setSourceError(false);
    try {
      const result = id
        ? await api.removeKey(id)
        : await api.addKeys(field?.value.trim() ?? "");
      if (result.count == null) throw Error();
      if (field) field.value = "";
      const { sources } = await api.list();
      setSaved(sources);
      if (!sources.some((item) => item.manual))
        catalogSet((prev) => ({ ...prev, [MANUAL]: [] }));
      if (append === MANUAL) cancel();
    } catch {
      setSourceError(true);
    } finally {
      loading(false);
    }
  }
  async function prepare(
    list: NodeRow[],
    name = append,
    pairs?: Record<string, string>,
  ) {
    if (!api || !name || !data.revision) {
      show(true);
      return;
    }
    const candidates = list.filter(
      (n) => !old.has(n.id) && (!n.reason || n.reason === "unverified"),
    );
    loading(true);
    problem(false);
    skip([]);
    const rejected = new Set<string>();
    try {
      for (let i = 0; i < candidates.length; i += 8) {
        const part = candidates.slice(i, i + 8);
        setProgress(
          t("Проверка", "Checking") + " " + i + " / " + candidates.length,
        );
        const result = await api.validate(
          name,
          part.map((n) => n.id).join(","),
          data.revision,
        );
        if (result.error) {
          problem(result.error);
          return;
        }
        if (
          !result.skipped ||
          result.skipped.length + result.accepted !== part.length
        )
          throw Error();
        for (const id of result.skipped) rejected.add(id);
      }
      const accepted = new Set(
        candidates.filter((n) => !rejected.has(n.id)).map((n) => n.id),
      );
      skip(list.filter((n) => !old.has(n.id) && !accepted.has(n.id)));
      if (pairs) {
        setSync({ name, nodes: list.filter((n) => accepted.has(n.id)), pairs });
        show(true);
        return;
      }
      edit(
        Object.fromEntries(
          list
            .filter((n) => !old.has(n.id))
            .map((n) => [n.id, accepted.has(n.id)]),
        ),
      );
      show(true);
    } catch {
      problem(true);
    } finally {
      loading(false);
      setProgress("");
    }
  }
  async function importFeed(
    file: File | string | Source,
    replace = false,
    all = false,
  ) {
    loading(true);
    fail("");
    try {
      let result: Data;
      if (typeof file === "object" && "updated" in file) {
        if (!api) throw Error();
        result = await api.read(file.name);
      } else if (typeof file === "string" && window.podkopPreview) {
        result = await window.podkopPreview(file);
      } else {
        if (typeof file !== "string" && file.size > 2097152) throw Error();
        const res = await fetch("/hub-import", {
          method: "POST",
          headers: {
            "X-Hub": "local",
            "X-Source": typeof file === "string" ? "url" : "file",
          },
          body: typeof file === "string" ? JSON.stringify({ url: file }) : file,
        });
        if (!res.ok) throw Error();
        result = await res.json();
      }
      if (!result.nodes?.length) throw Error();
      const source =
        typeof file === "object" && "updated" in file
          ? file.name
          : "Feed " + (count + 1);
      const merged = new Map(
        (replace ? [] : (imported ?? [])).map((n) => [n.id, n]),
      );
      for (const node of result.nodes) {
        const previous = merged.get(node.id);
        merged.set(
          node.id,
          previous
            ? {
                ...previous,
                source: [
                  ...new Set([...previous.source.split(", "), source]),
                ].join(", "),
              }
            : { ...node, source },
        );
      }
      if (merged.size > 2000) throw Error();
      const savedName =
        (replace || !imported) && typeof file === "object" && "updated" in file
          ? file.name
          : "";
      if (replace) {
        edit({});
        notify(t("Источник", "Source"));
      } else notify("");
      problem(false);
      skip([]);
      catalogSet((prev) => ({ ...prev, [source]: result.nodes }));
      setAppend(savedName);
      record(
        [...merged.values()].map((n) =>
          savedName
            ? {
                ...n,
                enabled: data.nodes.some((existing) => existing.id === n.id),
              }
            : n,
        ),
      );
      sourceCount(replace ? 1 : count + 1);
      go(0);
      reset();
      select("");
      show(!savedName);
      if (all && savedName) await prepare([...merged.values()], savedName);
    } catch {
      fail("import");
    } finally {
      loading(false);
    }
  }
  const [trial, stage] = useState<{
    token: string;
    end: number;
    apply: boolean;
    expected?: Set<string>;
  } | null>(null);
  const [outcome, setOutcome] = useState("");
  const ready =
    !trial?.expected ||
    (!!data.active &&
      data.nodes.length === trial.expected.size &&
      data.nodes.every((n) => trial.expected?.has(n.id)));
  useEffect(() => {
    if (!read || !trial?.expected || ready || busy) return;
    let cancelled = false;
    let timer: number;
    async function poll() {
      try {
        const result = await read?.();
        if (!cancelled && result?.nodes && result.active) {
          set({
            ...result,
            nodes: result.nodes.map((n) => ({
              ...n,
              source: n.source || "Podkop",
              enabled: true,
            })),
          });
        }
      } catch {
        /* Podkop may still be restarting. */
      }
      if (!cancelled) timer = window.setTimeout(poll, 3000);
    }
    timer = window.setTimeout(poll, 3000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trial, ready, busy]);
  const [seconds, tick] = useState(0);
  const [trialError, problem] = useState<string | boolean>(false);
  const actionMessage =
    trialError === "busy"
      ? t(
          "Podkop занят. Если уже нажали «Применить», подтвердите или отмените изменения в исходной вкладке. Без подтверждения через 90 секунд (для групп больше 80 узлов — 240 секунд) сработает откат.",
          "Podkop is busy. If you clicked Apply, confirm or restore in the original tab. Unconfirmed changes roll back after 90 seconds (240 seconds for groups over 80 nodes).",
        )
      : trialError === "stale"
        ? t(
            "Состав группы изменился или движок запускается. Перечитайте список перед повторной попыткой.",
            "The group changed or the engine is starting. Reload the list before trying again.",
          )
        : trialError === "uncommitted"
          ? t(
              "Сначала примените или отмените несохранённые изменения Podkop в LuCI.",
              "Apply or discard pending Podkop edits in LuCI first.",
            )
          : null;
  const selector = window.hubSelector;
  const runtime = !!selector && !imported;
  const automatic = runtime ? data.selector === "main-urltest-out" : !manual;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh reads the current router snapshot
  useEffect(() => {
    if (!trial) return;
    const id = setInterval(() => {
      const left = Math.max(0, Math.ceil((trial.end - Date.now()) / 1000));
      tick(left);
      if (!left) {
        clearInterval(id);
        setOutcome("expired");
        stage(null);
        void refresh();
      }
    }, 1000);
    return () => clearInterval(id);
  }, [trial]);
  async function switchNode(
    action: "start" | "apply" | "confirm" | "rollback" | "test",
    id = "",
  ) {
    if (!selector || !data.revision) return;
    loading(true);
    problem(false);
    try {
      if (action === "test") {
        const { ms } = await selector.test(id, data.revision);
        if (!ms) throw Error();
        set((prev) => ({
          ...prev,
          nodes: prev.nodes.map((n) => (n.id === id ? { ...n, ms } : n)),
        }));
        return;
      }
      if (action === "start" || action === "apply") {
        const res =
          action === "apply"
            ? await selector.apply(
                sync ? "@sync:" + sync.name : disabling ? "@disable" : append,
                (sync?.nodes ?? (disabling ? removed : added))
                  .map((n) => n.id)
                  .join(","),
                data.revision,
              )
            : await selector.start(id, data.revision);
        if ("error" in res && typeof res.error === "string") {
          problem(res.error);
          return;
        }
        if (!res.token) throw Error();
        setOutcome("");
        tick(res.seconds);
        stage({
          token: res.token,
          end: Date.now() + res.seconds * 1000,
          apply: action === "apply",
          expected:
            action === "apply"
              ? sync
                ? new Set(
                    data.nodes.map(
                      (n) =>
                        sync.nodes.find((row) => sync.pairs[row.id] === n.id)
                          ?.id ?? n.id,
                    ),
                  )
                : new Set(
                    [
                      ...data.nodes.filter((n) => !disabling || next.has(n.id)),
                      ...added,
                    ].map((n) => n.id),
                  )
              : undefined,
        });
        cancel();
        select("");
        show(false);
      } else if (trial) {
        const res = await selector[
          trial.apply
            ? action === "confirm"
              ? "confirmApply"
              : "revertApply"
            : action
        ](trial.token);
        if (!res.ok) throw Error();
        setOutcome(action);
        stage(null);
      }
      await refresh();
    } catch {
      problem(true);
    } finally {
      loading(false);
    }
  }
  function choose(id: string) {
    if (runtime) {
      select(id || "auto");
      problem(false);
      show(true);
    } else select(id);
  }
  const combined = new Map(data.nodes.map((n) => [n.id, n]));
  const origins = new Map<string, string[]>();
  if (!imported)
    for (const item of saved) {
      for (const node of catalog[item.name] ?? []) {
        const names = origins.get(node.id) ?? [];
        let current = combined.get(node.id) ?? { ...node, enabled: false };
        if (
          current.reason === "excluded" &&
          !data.nodes.some((n) => n.id === node.id) &&
          (!node.reason || node.reason === "unverified")
        ) {
          names.unshift(item.name);
          current = { ...node, enabled: false };
        } else names.push(item.name);
        origins.set(node.id, names);
        combined.set(node.id, { ...current, source: names.join(", ") });
      }
    }
  const rows = imported ?? [...combined.values()];
  const sourceLabel = (value: string) =>
    value
      .split(", ")
      .map((v) => (v === MANUAL ? t("Вручную", "Manual") : v))
      .join(", ");

  const enabled = (n: NodeRow) => changes[n.id] ?? n.enabled;
  const group = rows.filter(enabled);
  const old = new Set(data.nodes.filter((n) => n.enabled).map((n) => n.id)),
    next = new Set(group.map((n) => n.id));
  const added = group.filter((n) => !old.has(n.id)),
    removed = append
      ? []
      : data.nodes.filter((n) => old.has(n.id) && !next.has(n.id));
  const active = data.nodes.find((n) => n.id === data.active);
  const selected = rows.find((n) => n.id === manual);
  const diff = added.length + removed.length;
  const disabling = runtime && removed.length > 0;
  const delay = (n: NodeRow) =>
    n.ms == null
      ? "—"
      : n.ms < 0
        ? t("Таймаут", "Timeout")
        : n.ms + t(" мс", " ms");
  const latency = (n: NodeRow) => (n.ms != null && n.ms >= 0 ? n.ms : Infinity);
  const reasons: Record<string, string> = {
    chain: t("Цепочка", "Chain"),
    excluded: t("Исключён", "Excluded"),
    unverified: t("Нужна проверка", "Unverified"),
    extra: "extra JSON",
    reality: "Reality",
    protocol: t("Протокол", "Protocol"),
    invalid: t("Ошибка", "Invalid"),
    transport: t("Транспорт", "Transport"),
    security: "TLS",
  };
  const options = (key: "region" | "transport" | "source") =>
    [
      ...new Set(rows.flatMap((n) => n[key].split(", ")).filter(Boolean)),
    ].sort();
  const excluded = new Set(
    saved.flatMap((item) =>
      (catalog[item.name] ?? [])
        .filter((n) => n.reason === "excluded")
        .map((n) => n.id),
    ),
  );
  const metrics = [
    ["on", "URLTest", group.length],
    [
      "up",
      t("Ответили", "Responded"),
      rows.filter((n) => latency(n) !== Infinity).length,
    ],
    ["down", t("Таймауты", "Timeouts"), rows.filter((n) => n.ms === -1).length],
    [
      "excluded",
      t("По правилам", "Rule matches"),
      rows.filter((n) => excluded.has(n.id)).length,
    ],
  ] as const;
  const filtered = rows.filter(
    (n) =>
      (!q || n.name.toLowerCase().includes(q.toLowerCase())) &&
      (!region || region === n.region) &&
      (!type || n.transport === type) &&
      (!source || n.source.split(", ").includes(source)) &&
      (!state ||
        (state === "on"
          ? runtime
            ? old.has(n.id)
            : enabled(n)
          : state === "up"
            ? latency(n) !== Infinity
            : state === "down"
              ? n.ms === -1
              : state === "excluded"
                ? excluded.has(n.id)
                : !!n.reason)),
  );
  if (sort)
    filtered.sort((a, b) =>
      latency(a) === Infinity || latency(b) === Infinity
        ? latency(a) - latency(b)
        : sort * (latency(a) - latency(b)),
    );
  function reset() {
    query("");
    country("");
    transport("");
    provider("");
    status("");
  }
  function cancel() {
    setSync(null);
    problem(false);
    edit({});
    select("");
    skip([]);
    notify("");
    setSourceError(false);
    sourceCount(0);
    setAppend("");
    record(null);
    show(false);
    reset();
  }
  const manualItem = saved.find((item) => item.manual) ?? {
    manual: true,
    name: MANUAL,
    count: 0,
    updated: 0,
    usage: {},
  };
  function sourceInfo(item: Source) {
    const { upload, download, total, expire } = item.usage;
    const gb = (n: number) => (n / 1073741824).toFixed(2) + " GiB";
    return (
      <div key={item.name} className="saved">
        <b>
          {item.name} · {item.count}
        </b>
        <span>
          {new Date(item.updated * 1000).toLocaleString(en ? "en" : "ru")}
        </span>
        {upload != null && download != null && (
          <span>
            {gb(upload + download)}
            {total ? " / " + gb(total) : ""}
          </span>
        )}
        {!!expire && (
          <span>
            {t("До ", "Until ")}
            {new Date(expire * 1000).toLocaleDateString(en ? "en" : "ru")}
          </span>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => manage("remove", item.name)}
        >
          {t("Удалить", "Remove")}
        </button>
      </div>
    );
  }
  const [drafts, setDrafts] = useState<Record<string, Policy>>({});
  function policyEditor(item: Source) {
    if (!api?.policy) return null;
    const save = api.policy;
    const draft = drafts[item.name] ??
      item.policy ?? { hours: 0, countries: "", exclude: "" };
    const update = (patch: Partial<Policy>) =>
      setDrafts((prev) => ({ ...prev, [item.name]: { ...draft, ...patch } }));
    const nodes = catalog[item.name] ?? [];
    const countries = draft.countries
      .toUpperCase()
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    const words = draft.exclude
      .split(/[,\n]/)
      .map((x) => x.trim())
      .filter(Boolean);
    const has = (list: string[], v: string) =>
      list.some((x) => x.toLowerCase() === v.toLowerCase());
    const toggle = (list: string[], v: string) =>
      (has(list, v)
        ? list.filter((x) => x.toLowerCase() !== v.toLowerCase())
        : [...list, v]
      ).join(", ");
    const regions = [
      ...new Set(
        [...countries, ...nodes.map((n) => n.region)].filter((x) =>
          /^[A-Z]{2}$/.test(x),
        ),
      ),
    ].sort();
    const matches = nodes.filter(
      (n) =>
        countries.includes(n.region) ||
        words.some((w) => n.name.toLowerCase().includes(w.toLowerCase())),
    );
    return (
      <details
        key={item.name}
        className="policy"
        open={page === 5 || undefined}
      >
        <summary>
          {page === 5
            ? item.name
            : t("Автообновление и исключения", "Updates and exclusions")}{" "}
          <small>
            {item.policy?.hours
              ? item.policy.hours + t(" ч", " h")
              : t("Выкл", "Off")}
          </small>
        </summary>
        <form
          onSubmit={async (e) => {
            e.preventDefault();

            loading(true);
            setSourceError(false);
            notify("");
            try {
              const value = await save(
                item.name,
                draft.hours,
                draft.countries,
                draft.exclude,
              );
              if (typeof value?.hours !== "number") throw Error();
              setSaved((prev) =>
                prev.map((s) =>
                  s.name === item.name ? { ...s, policy: value } : s,
                ),
              );
              setDrafts((prev) => {
                const next = { ...prev };
                delete next[item.name];
                return next;
              });
              notify(t("Настройки сохранены", "Settings saved"));
            } catch {
              setSourceError(true);
            } finally {
              loading(false);
            }
          }}
        >
          <label>
            {t("Обновлять каталог", "Refresh catalog")}
            <select
              name="hours"
              value={draft.hours}
              onChange={(e) => update({ hours: Number(e.target.value) })}
            >
              {[0, 1, 3, 6, 12, 24].map((h) => (
                <option key={h} value={h}>
                  {h ? h + t(" ч", " h") : t("Вручную", "Manually")}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("Исключить страны по коду", "Exclude country codes")}
            <input
              name="countries"
              placeholder="RU, CN"
              value={draft.countries}
              onChange={(e) => update({ countries: e.target.value })}
              pattern="( *[A-Za-z]{2} *)(, *[A-Za-z]{2} *)*"
            />
          </label>
          <div className="chips">
            {regions.map((code) => (
              <button
                type="button"
                key={code}
                aria-pressed={countries.includes(code)}
                onClick={() => update({ countries: toggle(countries, code) })}
              >
                {flag(code)} {code}
              </button>
            ))}
          </div>
          <label>
            {t(
              "Исключить по части названия через запятую",
              "Exclude name fragments, comma separated",
            )}
            <textarea
              name="exclude"
              placeholder="LTE, Mobile"
              value={draft.exclude}
              onChange={(e) => update({ exclude: e.target.value })}
            />
          </label>
          <div className="chips">
            {[
              "LTE",
              "4G",
              "обход",
              "мобил",
              "телефон",
              "whitelist",
              "bypass",
            ].map((word) => (
              <button
                key={word}
                type="button"
                aria-pressed={has(words, word)}
                onClick={() => update({ exclude: toggle(words, word) })}
              >
                {word}
              </button>
            ))}
          </div>
          <section className="matches">
            <b aria-live="polite">
              {t("Совпадения", "Matches")} · {matches.length} / {nodes.length}
            </b>
            {matches.map((n) => (
              <div key={n.id}>
                <span>{n.name}</span>
                <small>
                  {old.has(n.id) ? "URLTest · " : ""}
                  {countries.includes(n.region)
                    ? n.region
                    : words.find((w) =>
                        n.name.toLowerCase().includes(w.toLowerCase()),
                      )}
                </small>
              </div>
            ))}
          </section>
          <span>
            {t(
              "Обновляется только каталог. Ручные ключи и рабочая группа сохраняются. Изменения маршрутов применяются отдельно.",
              "Only the catalog updates. Manual keys and the active group stay intact. Apply routing changes separately.",
            )}
          </span>
          {item.status?.checked && (
            <span>
              {item.status.error
                ? t("Ошибка проверки · ", "Check failed · ")
                : t("Проверено · ", "Checked · ")}
              {new Date(item.status.checked * 1000).toLocaleString(
                en ? "en" : "ru",
              )}{" "}
              {item.status.error}
            </span>
          )}
          <button
            type="submit"
            className="primary"
            disabled={busy || !drafts[item.name]}
          >
            {t("Сохранить настройки", "Save settings")}
          </button>
        </form>
      </details>
    );
  }
  const blocks = api && (
    <div className="catalog">
      {[...saved.filter((item) => !item.manual), manualItem].map((item) => (
        <details key={item.name} className="collection">
          <summary>
            {item.manual ? manualTitle : item.name}
            <small>{item.count}</small>
          </summary>
          {!item.manual && page === 1 && sourceInfo(item)}
          {!item.manual && page === 1 && policyEditor(item)}
          <div className="actions">
            {item.count > 0 && (
              <button
                type="button"
                className="primary"
                disabled={busy || !!trial || !active}
                onClick={() => importFeed(item, true, true)}
              >
                {t("Добавить все", "Add all")}
              </button>
            )}
            {item.count > 0 && (
              <button
                type="button"
                disabled={busy || !!trial}
                onClick={() => importFeed(item, true)}
              >
                {t("Выбрать серверы", "Select servers")}
              </button>
            )}
            {!item.manual && (
              <button
                type="button"
                disabled={busy || !!trial}
                onClick={() => pullSource(item.name)}
              >
                {t("Обновить", "Refresh")}
              </button>
            )}
            {item.manual &&
              (window.isSecureContext ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void changeKeys(
                      e.currentTarget.querySelector("textarea") ?? undefined,
                    );
                  }}
                >
                  <textarea
                    required
                    maxLength={65536}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    aria-label="VLESS, Trojan, Hysteria2"
                    placeholder={t(
                      "VLESS, Trojan, Hysteria2 · по одному на строку",
                      "VLESS, Trojan, Hysteria2 · one per line",
                    )}
                  />
                  <button type="submit" className="primary" disabled={busy}>
                    {t("Добавить ключи", "Add keys")}
                  </button>
                </form>
              ) : (
                <a href={"https://" + location.hostname + location.pathname}>
                  {t(
                    "Для ввода ключей откройте LuCI по HTTPS",
                    "Open LuCI over HTTPS to enter keys",
                  )}
                </a>
              ))}
          </div>
          {(catalog[item.name] ?? []).map((n) => (
            <div key={n.id} className="entry">
              <b>{n.name}</b>
              <small>
                {n.reason === "excluded"
                  ? reasons.excluded
                  : n.transport.toUpperCase()}
              </small>
              {old.has(n.id) && <Check />}
              {item.manual && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => changeKeys(undefined, n.id)}
                >
                  {t("Удалить", "Remove")}
                </button>
              )}
            </div>
          ))}
        </details>
      ))}
    </div>
  );
  const tabs = [
    t("Серверы", "Servers"),
    t("Подписки", "Subscriptions"),
    t("Маршрутизация", "Routing"),
    t("Диагностика", "Diagnostics"),
    t("Настройки", "Settings"),
    t("Исключения", "Exclusions"),
  ];
  const msg =
    error === "import"
      ? t(
          "Не удалось прочитать подписку. Список сохранён.",
          "Import failed. List preserved.",
        )
      : error === "access"
        ? t("Нет доступа", "Access denied")
        : t(
            "Ошибка подключения. Данные могут устареть.",
            "RPC error. Data may be stale.",
          );
  const filter = (
    label: string,
    key: "region" | "transport" | "source",
    value: string,
    fn: (v: string) => void,
  ) => (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => fn(e.target.value)}
    >
      <option value="">{label}</option>
      {options(key).map((v) => (
        <option key={v} value={v}>
          {key === "region" ? flag(v) : null}{" "}
          {key === "transport" ? v.toUpperCase() : sourceLabel(v)}
        </option>
      ))}
    </select>
  );
  return (
    <div className={dark ? "ph night" : "ph"} lang={en ? "en" : "ru"}>
      <div className="wrap">
        <header>
          <span className="logo">
            <Layers3 />
          </span>
          <strong>
            Podkop <i>Hub</i>
          </strong>
          <small>{demo ? t("Демо", "Demo") : "LuCI"}</small>
          <button
            type="button"
            className="push"
            onClick={() => theme(!dark)}
            aria-label={t("Тема", "Theme")}
          >
            {dark ? <Sun /> : <Moon />}
          </button>
        </header>
        <nav>
          {[0, 1, ...(api?.policy ? [5] : []), 2, 3, 4].map((i) => {
            const Icon = [
              Server,
              CloudDownload,
              Network,
              Activity,
              Settings2,
              ListFilter,
            ][i];
            return (
              <button
                type="button"
                key={tabs[i]}
                disabled={busy || disabling}
                aria-current={page === i ? "page" : undefined}
                onClick={() => {
                  go(i);
                  if (i === 1 || i === 5) void manage();
                }}
              >
                <Icon />
                {tabs[i]}
              </button>
            );
          })}
        </nav>
        {page <= 1 && sourceError && (
          <aside role="alert">
            {sourceError === "oversized"
              ? t("Подписка превышает 8 МиБ.", "Subscription exceeds 8 MiB.")
              : sourceError === "loss"
                ? t(
                    "Слишком много серверов исчезло или нет совместимых узлов.",
                    "Too many entries disappeared or no compatible nodes remain.",
                  )
                : sourceError === "dns"
                  ? t(
                      "DNS не разрешил адрес подписки.",
                      "Subscription DNS lookup failed.",
                    )
                  : sourceError === "fetch"
                    ? t(
                        "Провайдер не вернул подписку. Проверьте доступность и срок действия ссылки.",
                        "Could not download the subscription. Check connectivity and link expiry.",
                      )
                    : typeof sourceError === "string"
                      ? t(
                          "Не удалось обновить подписку.",
                          "Subscription refresh failed.",
                        ) +
                        " (" +
                        sourceError +
                        ")"
                      : t(
                          "Проверьте доступ к источнику и формат ключей.",
                          "Check source access and key format.",
                        )}
            {typeof sourceError === "string" &&
              t(
                " Предыдущий каталог сохранён.",
                " Previous catalog preserved.",
              )}
          </aside>
        )}
        {!append && notice && <aside role="status">{notice}</aside>}
        {page === 0 && append && (
          <aside>
            <span role="status">
              {notice} {append === MANUAL ? manualTitle : append} ·{" "}
              {rows.length}
            </span>{" "}
            · {t("Текущие записи сохранятся.", "Existing entries are kept.")}
          </aside>
        )}
        {outcome && !trial && (
          <aside role="status">
            {outcome === "confirm"
              ? t("Изменения подтверждены.", "Changes confirmed.")
              : outcome === "rollback"
                ? t("Возвращена предыдущая группа.", "Previous group restored.")
                : t(
                    "Время подтверждения истекло. Проверьте состав группы после отката.",
                    "Confirmation expired. Check group membership after rollback.",
                  )}
            <button type="button" onClick={() => setOutcome("")}>
              {t("Закрыть", "Close")}
            </button>
          </aside>
        )}
        {trial && (
          <aside className="trial" role="status">
            {trial.apply && (
              <span>
                {ready
                  ? t(
                      "Состав проверен. Подтвердите изменения до отката.",
                      "Group verified. Confirm before rollback.",
                    )
                  : t(
                      "Ожидание запуска Podkop и проверки состава…",
                      "Waiting for Podkop and verifying membership…",
                    )}
              </span>
            )}
            <b>
              {t("До отката", "Rollback in")} · {seconds} s
            </b>
            <button
              type="button"
              className="primary"
              disabled={busy || !ready}
              onClick={() => switchNode("confirm")}
            >
              {t("Подтвердить", "Confirm")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => switchNode("rollback")}
            >
              {t("Вернуть", "Restore")}
            </button>
          </aside>
        )}
        {trialError && !preview && (
          <aside role="alert">
            {actionMessage ??
              t(
                "Проверьте соединение и обновите группу Podkop. После перезапуска дождитесь готовности движка перед подтверждением.",
                "Check connectivity and reload the Podkop group. Wait for the engine to restart before confirming.",
              )}
            {!trial && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  cancel();
                  void refresh();
                }}
              >
                {t("Перечитать группу", "Reload group")}
              </button>
            )}
          </aside>
        )}
        {error && (
          <aside role="alert">
            {msg}
            <button type="button" onClick={refresh}>
              {t("Повторить", "Retry")}
            </button>
          </aside>
        )}
        {progress && <p role="status">{progress}</p>}
        {busy && !scan?.running && (
          <p role="status">
            <LoaderCircle className="animate-spin" />{" "}
            {t("Загрузка…", "Loading…")}
          </p>
        )}
        {page === 0 ? (
          <>
            <section className="hero">
              <div>
                <small>
                  <span className="dot" />{" "}
                  {active
                    ? t("Активный сервер", "Active server")
                    : t("Группа Podkop", "Podkop group")}
                </small>
                <h1>
                  {active ? (
                    !/^\p{Regional_Indicator}{2}/u.test(active.name) &&
                    flag(active.region)
                  ) : (
                    <Network />
                  )}{" "}
                  {active?.name ?? data.section}
                </h1>
                <span>
                  {active
                    ? `${active.protocol} · ${active.transport.toUpperCase()} · ${delay(active)}`
                    : t("Текущий узел неизвестен", "Current node unknown")}
                </span>
              </div>
              <div className="summary">
                <small>URLTest</small>
                <b>
                  {group.length} <em>/ {rows.length}</em>
                </b>
                <small>{t("в группе", "in group")}</small>
              </div>
              <div className="mode">
                <small>{t("План выбора", "Selection preview")}</small>
                <div>
                  <button
                    type="button"
                    disabled={
                      !!append ||
                      disabling ||
                      (runtime && (!active || busy || !!trial || automatic))
                    }
                    aria-pressed={automatic}
                    onClick={() => choose("")}
                  >
                    {t("Авто", "Auto")}
                  </button>
                  <button
                    type="button"
                    disabled={
                      !!append ||
                      disabling ||
                      !group.length ||
                      (runtime && (!active || busy || !!trial))
                    }
                    aria-pressed={!automatic}
                    onClick={() =>
                      choose(runtime ? (data.active ?? "") : group[0].id)
                    }
                  >
                    {t("Вручную", "Manual")}
                  </button>
                </div>
              </div>
            </section>
            {!append && !disabling && (
              <div className="metrics">
                {metrics.map(([id, label, count]) => (
                  <button
                    type="button"
                    key={id}
                    aria-pressed={state === id}
                    onClick={() => {
                      reset();
                      status(state === id ? "" : id);
                    }}
                  >
                    <span>{label}</span>
                    <strong>{count}</strong>
                    <i
                      style={{
                        width: (100 * count) / Math.max(1, rows.length) + "%",
                      }}
                    />
                  </button>
                ))}
              </div>
            )}
            {!append && !disabling && blocks}
            {runtime && !automatic && (
              <aside>
                {t(
                  "Чтобы отключить узлы URLTest, сначала выберите «Авто».",
                  "Switch to Auto before disabling URLTest nodes.",
                )}
              </aside>
            )}
            {disabling && (
              <aside>
                {t(
                  "Снимите отметки у ненужных серверов и откройте предпросмотр. Ключи останутся в каталоге.",
                  "Uncheck servers and open Preview. Keys stay in the catalog.",
                )}
              </aside>
            )}
            <div className="title">
              <h2>
                {tabs[0]} <small>{filtered.length}</small>
              </h2>
              {runtime && (
                <button
                  type="button"
                  disabled={scan?.running ? false : busy || !!trial || !active}
                  onClick={() => {
                    if (scan?.running) stop.current = true;
                    else void pingAll();
                  }}
                >
                  <Activity />
                  {scan?.running
                    ? t("Остановить", "Stop")
                    : t("Проверить все", "Test all")}{" "}
                  · {data.nodes.length}
                </button>
              )}
              {append && (
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !!trial || !active}
                  onClick={() => prepare(rows)}
                >
                  {t("Добавить все", "Add all")}
                </button>
              )}
              {api && append !== MANUAL && (
                <button
                  type="button"
                  className="push primary"
                  onClick={() => pullSource()}
                  disabled={busy || !!trial || disabling}
                >
                  <CloudDownload />
                  {t("Обновить подписку", "Refresh subscription")}
                </button>
              )}
              <button
                type="button"
                className={api ? "" : "push"}
                onClick={
                  append
                    ? () => {
                        if (
                          !diff ||
                          confirm(t("Отменить изменения?", "Discard changes?"))
                        )
                          cancel();
                      }
                    : refresh
                }
                disabled={busy || disabling}
                aria-label={
                  append
                    ? t("Ко всем серверам", "All servers")
                    : t("Обновить группу Podkop", "Reload Podkop group")
                }
              >
                {append ? (
                  t("Ко всем серверам", "All servers")
                ) : (
                  <>
                    <RefreshCw />
                    {api ? null : t("Обновить список", "Refresh list")}
                  </>
                )}
              </button>
            </div>
            {runtime && scan && (
              <div className="scan" role="status">
                <progress
                  max={scan.total}
                  value={scan.done}
                  aria-label="URLTest"
                />
                <span>
                  {scan.running
                    ? "URLTest"
                    : scan.done === scan.total
                      ? t("Готово", "Done")
                      : t("Прервано", "Interrupted")}{" "}
                  · {scan.done}/{scan.total}
                </span>
                <b>
                  {t("Ответили", "Online")} · {scan.ok}
                </b>
                <span>
                  {t("Таймаут", "Timeout")} ·{" "}
                  {scan.done - scan.ok - scan.errors}
                </span>
                {scan.errors > 0 && (
                  <span>
                    {t("Ошибки", "Errors")} · {scan.errors}
                  </span>
                )}
                {rows.length > scan.total && (
                  <span>
                    {t("Вне URLTest", "Outside URLTest")} ·{" "}
                    {rows.length - scan.total}
                  </span>
                )}
                {!scan.running && !scan.ok && scan.done === scan.total && (
                  <span>
                    {t(
                      "Нет ответов. Проверьте интернет и обновите подписку.",
                      "No replies. Check your connection and refresh the subscription.",
                    )}
                  </span>
                )}
              </div>
            )}
            <div className="filters">
              <div className="search">
                <Search />
                <input
                  aria-label={t("Поиск сервера", "Find server")}
                  id="ph-search"
                  placeholder={t("Поиск сервера", "Find server")}
                  value={q}
                  onChange={(e) => query(e.target.value)}
                />
              </div>
              {filter(t("Все страны", "Countries"), "region", region, country)}
              {filter(
                t("Транспорт", "Transport"),
                "transport",
                type,
                transport,
              )}
              {filter(t("Источники", "Sources"), "source", source, provider)}
              <select
                value={state}
                aria-label={t("Статус", "Status")}
                onChange={(e) => status(e.target.value)}
              >
                <option value="">{t("Все статусы", "All states")}</option>
                <option value="on">URLTest</option>
                <option value="up">{t("Доступны", "Available")}</option>
                <option value="down">{t("Таймаут", "Timeout")}</option>
                <option value="excluded">
                  {t("По правилам", "Rule matches")}
                </option>
                <option value="issue">{t("Ограничения", "Limited")}</option>
              </select>
            </div>
            <section className="gridbox">
              <div className="row head">
                <span>{t("Сервер", "Server")}</span>
                <span>{t("Источник", "Source")}</span>
                <span>{t("Протокол", "Protocol")}</span>
                <button
                  type="button"
                  onClick={() => order(sort === 1 ? -1 : 1)}
                >
                  {t("Задержка", "Latency")}
                  <ArrowUpDown />
                </button>
                <span>URLTest</span>
              </div>
              {filtered.map((n) => (
                <div
                  key={n.id}
                  className={`row ${n.id === manual ? "chosen" : ""}`}
                >
                  <button
                    type="button"
                    className="name"
                    disabled={
                      !!append ||
                      disabling ||
                      !enabled(n) ||
                      (runtime && (!active || !!trial || busy))
                    }
                    onClick={() => choose(n.id)}
                  >
                    {!/^\p{Regional_Indicator}{2}/u.test(n.name) && (
                      <span>{flag(n.region)}</span>
                    )}
                    <b>{n.name}</b>
                    {(manual || data.active) === n.id && <Check />}
                  </button>
                  <span className="source">
                    {sourceLabel(n.source)}
                    {excluded.has(n.id) && old.has(n.id) && (
                      <small> · {t("Под правилом", "Rule match")}</small>
                    )}
                  </span>
                  <span className="proto">
                    {n.protocol}{" "}
                    <small>
                      {n.reason === "excluded"
                        ? reasons.excluded
                        : n.transport.toUpperCase()}
                    </small>
                  </span>
                  <span
                    className={
                      n.reason || n.ms === -1
                        ? "warn"
                        : latency(n) < 100
                          ? "good"
                          : ""
                    }
                  >
                    {runtime && old.has(n.id) ? (
                      <button
                        type="button"
                        className="probe"
                        disabled={busy || !active || !!trial}
                        aria-label={t("Проверить ", "Check ") + n.name}
                        onClick={() => switchNode("test", n.id)}
                      >
                        {n.ms == null ? t("Проверить", "Test") : delay(n)}
                      </button>
                    ) : n.reason ? (
                      reasons[n.reason]
                    ) : (
                      delay(n)
                    )}
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-checked={enabled(n)}
                    aria-label={`URLTest ${n.name}`}
                    checked={enabled(n)}
                    disabled={
                      busy ||
                      (!demo &&
                        !imported &&
                        (!active ||
                          !origins.has(n.id) ||
                          (old.has(n.id)
                            ? !automatic || (enabled(n) && group.length <= 1)
                            : disabling))) ||
                      !!trial ||
                      (!!append && old.has(n.id)) ||
                      (!!n.reason &&
                        !(
                          (append || origins.has(n.id)) &&
                          n.reason === "unverified"
                        ))
                    }
                    onChange={(e) => {
                      if (!imported && !old.has(n.id) && origins.has(n.id)) {
                        const name = origins.get(n.id)![0];
                        setAppend(name);
                        record(
                          rows
                            .filter((row) =>
                              origins.get(row.id)?.includes(name),
                            )
                            .map((row) => ({ ...row, source: name })),
                        );
                        reset();
                        void prepare([n], name);
                        return;
                      }
                      edit({ ...changes, [n.id]: e.target.checked });
                      if (n.id === manual) select("");
                    }}
                  />
                </div>
              ))}
              {!filtered.length && !busy && (
                <p>
                  {rows.length
                    ? t("Ничего не найдено", "No matches")
                    : t("Пустая подписка", "Empty subscription")}{" "}
                  <button type="button" onClick={reset}>
                    {t("Сбросить", "Reset")}
                  </button>
                </p>
              )}
            </section>
          </>
        ) : (
          <section className="panel">
            <h2>{tabs[page]}</h2>
            {page === 5 ? (
              <div className="catalog">
                <p>
                  {t(
                    "Правила действуют только на выбранную подписку. Метка URLTest означает, что узел ещё включён.",
                    "Rules apply only to their source. URLTest marks nodes still in the active group.",
                  )}
                </p>
                {saved.some((x) => !x.manual) ? (
                  saved.filter((x) => !x.manual).map(policyEditor)
                ) : (
                  <button type="button" onClick={() => go(1)}>
                    {t("Добавить подписку", "Add subscription")}
                  </button>
                )}
              </div>
            ) : page === 1 ? (
              <>
                {blocks}
                {!api &&
                  options("source").map((s) => (
                    <p key={s}>
                      {s} ·{" "}
                      {
                        rows.filter((n) => n.source.split(", ").includes(s))
                          .length
                      }
                    </p>
                  ))}
                {((demo && import.meta.env.DEV) || window.podkopPreview) &&
                  (window.isSecureContext ? (
                    <div className="feed">
                      <p>
                        {t(
                          api
                            ? "Предпросмотр не сохраняет ссылку. Для хранения на роутере задайте имя и нажмите «Сохранить»."
                            : "Предпросмотр до перезагрузки страницы.",
                          api
                            ? "Preview is temporary. Enter a name and choose Save to store on the router."
                            : "Preview until page reload.",
                        )}
                      </p>
                      {api && (
                        <input
                          id="ph-source"
                          aria-label={t("Имя", "Name")}
                          placeholder={t("Имя подписки", "Source name")}
                          maxLength={48}
                        />
                      )}
                      <input
                        aria-label="HTTPS URL"
                        id="ph-url"
                        type="password"
                        autoComplete="off"
                        placeholder="https://…"
                        maxLength={4096}
                      />
                      <button
                        type="button"
                        disabled={busy || (!imported && (!!diff || !!manual))}
                        onClick={() => {
                          const field =
                            document.querySelector<HTMLInputElement>("#ph-url");
                          if (field?.value) {
                            void importFeed(field.value);
                            field.value = "";
                          }
                        }}
                      >
                        {t("Добавить в предпросмотр", "Add to preview")}
                      </button>
                      {api && (
                        <button
                          type="button"
                          className="primary"
                          disabled={busy}
                          onClick={() => {
                            const name = document
                              .querySelector<HTMLInputElement>("#ph-source")
                              ?.value.trim();
                            const field =
                              document.querySelector<HTMLInputElement>(
                                "#ph-url",
                              );
                            if (name && field?.value) {
                              void manage("save", name, field.value);
                              field.value = "";
                            } else {
                              setSourceError(true);
                            }
                          }}
                        >
                          {t("Сохранить", "Save")}
                        </button>
                      )}
                    </div>
                  ) : (
                    <p>
                      {t(
                        "Для ввода ссылки откройте LuCI по HTTPS.",
                        "Use HTTPS for subscription links.",
                      )}
                    </p>
                  ))}
                {demo && import.meta.env.DEV && (
                  <label>
                    {t(
                      "Локальный предпросмотр файла вместо демо",
                      "Preview file in place of demo",
                    )}
                    <input
                      type="file"
                      disabled={busy || (!imported && (!!diff || !!manual))}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void importFeed(f);
                        e.target.value = "";
                      }}
                    />
                  </label>
                )}
              </>
            ) : page === 2 ? (
              <>
                <p>
                  Podkop / {data.section} · URLTest · {group.length}
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => (append ? prepare(added) : show(true))}
                >
                  {t("Предпросмотр", "Preview")}
                </button>
              </>
            ) : page === 3 ? (
              <>
                <p>
                  {demo ? "Demo · JSON" : "LuCI · rpcd"} ·{" "}
                  {error ? msg : rows.length}
                </p>
                {Object.entries(reasons).map(
                  ([k, v]) =>
                    rows.some((n) => n.reason === k) && (
                      <p key={k}>
                        {v} · {rows.filter((n) => n.reason === k).length}
                      </p>
                    ),
                )}
              </>
            ) : (
              <>
                <button type="button" onClick={() => language(!en)}>
                  {en ? "Русский" : "English"}
                </button>
                <button type="button" onClick={() => theme(!dark)}>
                  {dark ? t("Светлая", "Light") : t("Тёмная", "Dark")}
                </button>
              </>
            )}
          </section>
        )}
        {(diff > 0 || manual || imported) && (
          <footer>
            <b>
              +{added.length} / −{removed.length}
            </b>
            <button type="button" disabled={busy} onClick={cancel}>
              {t("Отменить", "Cancel")}
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => (append ? prepare(added) : show(true))}
            >
              {t("Предпросмотр", "Preview")}
              <ChevronRight />
            </button>
          </footer>
        )}
        {preview && (
          <dialog
            ref={(el) => {
              if (el && !el.open) el.showModal();
            }}
            onCancel={() => {
              setSync(null);
              show(false);
            }}
          >
            <button
              type="button"
              className="close"
              aria-label={t("Закрыть", "Close")}
              onClick={() => {
                setSync(null);
                show(false);
              }}
            >
              <X />
            </button>
            <h2>Podkop / {data.section}</h2>
            <p>
              {selected?.name ?? "URLTest"} · {group.length}
            </p>
            {runtime && manual && (
              <>
                <p>
                  {t(
                    "Переключить main на 60 секунд. Подтвердите выбор после проверки связи, иначе Hub вернёт предыдущий режим.",
                    "Try this selection for 60 seconds. Confirm connectivity or Hub will restore the previous selection.",
                  )}
                </p>
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => switchNode("start", manual)}
                >
                  {t("Переключить", "Switch")}
                </button>
                {trialError && (
                  <aside role="alert">
                    {t(
                      "Не удалось переключить. Проверьте задержку и обновите список.",
                      "Switch failed. Test latency and refresh.",
                    )}
                  </aside>
                )}
              </>
            )}
            {(append || disabling || sync) && (
              <>
                {skipped.length > 0 && (
                  <details>
                    <summary>
                      {t("Пропущено", "Skipped")} · {skipped.length}
                    </summary>
                    {skipped.map((n) => (
                      <p key={n.id}>
                        {n.name} ·{" "}
                        {n.reason && n.reason !== "unverified"
                          ? reasons[n.reason]
                          : t(
                              "Проверка движка не пройдена",
                              "Engine check failed",
                            )}
                      </p>
                    ))}
                  </details>
                )}
                {sync ? (
                  <>
                    <p>
                      {t(
                        "Обновятся только выбранные ранее узлы с уникальным совпадением имени. Остальные подключения сохранятся. После перезапуска подтвердите изменения.",
                        "Only previously selected nodes with unique matching names will update. Other connections stay. Confirm after restart.",
                      )}
                    </p>
                    {!automatic && (
                      <p>
                        {t(
                          "Сначала переключитесь на Авто.",
                          "Switch to Auto first.",
                        )}
                      </p>
                    )}
                    {sync.nodes.map((n) => (
                      <p key={n.id}>
                        {n.name} · {n.transport.toUpperCase()}
                      </p>
                    ))}
                  </>
                ) : disabling ? (
                  <p>
                    {t(
                      "Выбранные серверы будут исключены из URLTest. Подписки и ручные ключи сохранятся. После перезапуска подтвердите связь, иначе изменения откатятся.",
                      "Selected servers will leave URLTest. Subscriptions and manual keys are kept. Confirm after restart or the change will roll back.",
                    )}
                  </p>
                ) : (
                  <p>
                    {t(
                      "Задержки маски фрагментации из ссылок finalmask движок не применяет. ",
                      "The engine ignores fragment mask delays in finalmask links. ",
                    )}
                    {t(
                      "Существующие узлы останутся. Podkop перезапустит соединения. Через 90 секунд (для групп больше 80 узлов — 240 секунд) без подтверждения восстановится предыдущая конфигурация.",
                      "Existing nodes stay. Podkop will reload connections. Confirm within 90 seconds (240 seconds for groups over 80 nodes) to keep the new configuration.",
                    )}
                  </p>
                )}
                <button
                  type="button"
                  className="primary"
                  disabled={
                    busy ||
                    !!trial ||
                    !active ||
                    (sync
                      ? !automatic || !sync.nodes.length
                      : disabling
                        ? !group.length
                        : added.length === 0)
                  }
                  onClick={() => switchNode("apply")}
                >
                  {sync
                    ? t("Заменить ключи", "Replace keys") +
                      " · " +
                      sync.nodes.length
                    : disabling
                      ? t("Отключить", "Disable") + " · " + removed.length
                      : t("Применить", "Apply") + " +" + added.length}
                </button>
                {trialError && (
                  <aside role="alert">
                    {actionMessage ??
                      t(
                        "Применение не удалось. Проверьте конфигурацию и несохранённые изменения.",
                        "Apply failed. Check configuration and pending edits.",
                      )}
                  </aside>
                )}
              </>
            )}
            {!append && (!group.length || removed.length > old.size / 2) && (
              <aside role="alert">
                {t(
                  "Будет удалена большая часть группы или все серверы.",
                  "Most or all servers would be removed.",
                )}
              </aside>
            )}
            {!sync &&
              [added, removed].map((list, i) => (
                <details open={disabling && i === 1} key={i ? "remove" : "add"}>
                  <summary>
                    {i
                      ? disabling
                        ? t("Исключить", "Exclude")
                        : t("Удалить", "Remove")
                      : t("Добавить", "Add")}{" "}
                    · {list.length}
                  </summary>
                  {list.map((n) => (
                    <p key={n.id}>{n.name}</p>
                  ))}
                </details>
              ))}
            {!sync && !append && !disabling && !(runtime && manual) && (
              <p>
                {t(
                  "Предпросмотр без записи на роутер.",
                  "Preview only. No router changes.",
                )}
              </p>
            )}
            <button type="button" disabled={busy} onClick={cancel}>
              {t("Отменить изменения", "Discard changes")}
            </button>
          </dialog>
        )}
      </div>
    </div>
  );
}
const root = document.getElementById("podkop-hub");
if (root) createRoot(root).render(<App />);
