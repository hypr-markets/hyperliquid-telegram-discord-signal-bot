import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Allocation, ConfigField } from "@hypr/core";
import type { MarketOption } from "../shared.ts";
import { I } from "./Icons.tsx";

type Values = Record<string, unknown>;

/** Draws the settings form from the app's field list: one card per group, no per-app UI code. */
export function Fields({ fields, values, markets, onChange, disabled }: { fields: ConfigField[]; values: Values; markets: MarketOption[]; onChange: (key: string, value: unknown) => void; disabled?: boolean }) {
  const visible = fields.filter((f) => !f.showIf || values[f.showIf.key] === f.showIf.equals);
  const groups: { name: string; fields: ConfigField[] }[] = [];
  for (const f of visible) {
    const name = f.group ?? "General";
    const g = groups.find((x) => x.name === name);
    if (g) g.fields.push(f);
    else groups.push({ name, fields: [f] });
  }
  return (
    <>
      {groups.map((g) => (
        <section key={g.name} className={`section ${disabled ? "locked" : ""}`} aria-label={g.name}>
          <div className="section-head">
            <h3>{g.name}</h3>
          </div>
          {g.fields.map((f) => (
            <Field key={f.key} field={f} value={values[f.key]} markets={markets} disabled={disabled} hideLabel={g.fields.length === 1 && f.label === g.name} onChange={(v) => onChange(f.key, v)} />
          ))}
        </section>
      ))}
    </>
  );
}

const isAddress = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s);

function Field({ field: f, value, markets, onChange, disabled, hideLabel }: { field: ConfigField; value: unknown; markets: MarketOption[]; onChange: (v: unknown) => void; disabled?: boolean; hideLabel?: boolean }) {
  if (f.type === "toggle") {
    return (
      <div className="field field-control">
        <label className="switch-row">
          <input type="checkbox" className="switch" role="switch" checked={!!value} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
          <span className="switch-text">
            {f.label}
            {f.help && <span className="help">{f.help}</span>}
          </span>
        </label>
      </div>
    );
  }
  const text = String(value ?? "");
  const addressError = f.type === "address" && text !== "" && !isAddress(text) ? "This should be a 0x address with 40 characters after the 0x." : null;
  return (
    <div className={`field ${addressError ? "invalid" : ""}`}>
      <label htmlFor={f.key} className={hideLabel ? "sr-only" : undefined}>
        {f.label}
      </label>
      <div className="field-control">
        {f.type === "number" && <NumberInput id={f.key} value={value as number} unit={f.unit} min={f.min} max={f.max} step={f.step} disabled={disabled} onChange={onChange} />}
        {f.type === "text" &&
          (f.multiline ? (
            <textarea id={f.key} className="input" rows={5} value={text} placeholder={f.placeholder} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
          ) : (
            <input id={f.key} className="input" value={text} placeholder={f.placeholder} spellCheck={false} disabled={disabled} onChange={(e) => onChange(e.target.value)} onBlur={(e) => e.target.value !== e.target.value.trim() && onChange(e.target.value.trim())} />
          ))}
        {f.type === "address" && <input id={f.key} className="input mono-in" value={text} placeholder={f.placeholder} spellCheck={false} autoComplete="off" disabled={disabled} aria-invalid={!!addressError} onChange={(e) => onChange(e.target.value.trim())} />}
        {f.type === "secret" && <SecretInput id={f.key} value={text} placeholder={f.placeholder} disabled={disabled} onChange={onChange} />}
        {f.type === "select" && (
          <select id={f.key} className="select" value={text} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
            {f.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
        {f.type === "market" && <MarketPicker id={f.key} kind={f.kind} value={text} markets={markets} disabled={disabled} onChange={onChange} />}
        {f.type === "allocations" && <Allocations kind={f.kind} value={(value as Allocation[]) ?? []} markets={markets} disabled={disabled} onChange={onChange} />}
      </div>
      {addressError && (
        <div className="inline-error" role="alert">
          {addressError}
        </div>
      )}
      {f.help && <div className="help">{f.help}</div>}
    </div>
  );
}

function SecretInput({ id, value, placeholder, disabled, onChange }: { id: string; value: string; placeholder?: string; disabled?: boolean; onChange: (v: string) => void }) {
  const [show, setShow] = useState(false);
  return (
    <div className="input-wrap">
      <input id={id} className="input mono-in" type={show ? "text" : "password"} autoComplete="off" spellCheck={false} value={value} placeholder={placeholder} disabled={disabled} style={{ paddingRight: 40 }} onChange={(e) => onChange(e.target.value.trim())} />
      <button type="button" className="icon-btn sm reveal" title={show ? "Hide" : "Show"} aria-label={show ? "Hide" : "Show"} onClick={() => setShow((s) => !s)}>
        {show ? <I.eyeOff /> : <I.eye />}
      </button>
    </div>
  );
}

const fmtLimit = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 6 });

/** Number box with a unit inside it. Out-of-range values are flagged while typing and clamped when you leave the box. */
export function NumberInput({ id, value, unit, min, max, step, disabled, showError = true, onChange }: { id?: string; value: number; unit?: string; min?: number; max?: number; step?: number; disabled?: boolean; showError?: boolean; onChange: (v: number) => void }) {
  const [text, setText] = useState(value == null ? "" : String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (Number(text) !== value) setText(value == null ? "" : String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const n = Number(text);
  const error =
    text.trim() === "" || !Number.isFinite(n)
      ? focused
        ? null
        : "Enter a number."
      : min != null && n < min
        ? `The lowest allowed is ${fmtLimit(min)}${unit && unit.length < 6 ? ` ${unit}` : ""}.`
        : max != null && n > max
          ? `The highest allowed is ${fmtLimit(max)}${unit && unit.length < 6 ? ` ${unit}` : ""}.`
          : null;
  return (
    <>
      <div className="input-wrap">
        <input
          id={id}
          className="input num"
          inputMode="decimal"
          value={focused || !Number.isFinite(n) || text.trim() === "" || Math.abs(n) < 10_000 ? text : n.toLocaleString("en-US", { maximumFractionDigits: 8 })}
          disabled={disabled}
          aria-invalid={!!error}
          style={unit ? { paddingRight: 16 + unit.length * 7.2 } : undefined}
          onFocus={() => setFocused(true)}
          onChange={(e) => {
            const t = e.target.value.replace(",", ".");
            setText(t);
            const v = Number(t);
            if (t.trim() !== "" && Number.isFinite(v)) onChange(v);
          }}
          onBlur={() => {
            setFocused(false);
            let v = Number(text);
            if (!Number.isFinite(v) || text.trim() === "") v = value ?? 0;
            if (min != null && v < min) v = min;
            if (max != null && v > max) v = max;
            setText(String(v));
            onChange(v);
          }}
          onKeyDown={(e) => {
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            e.preventDefault();
            const s = step ?? 1;
            let v = (Number.isFinite(n) ? n : 0) + (e.key === "ArrowUp" ? s : -s);
            if (min != null) v = Math.max(min, v);
            if (max != null) v = Math.min(max, v);
            v = Number(v.toFixed(8));
            setText(String(v));
            onChange(v);
          }}
          step={step}
        />
        {unit && <span className="unit">{unit}</span>}
      </div>
      {showError && error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}
    </>
  );
}

const baseOf = (m: MarketOption) => m.label.split(/[-/]/)[0]!.toUpperCase();
/** Shown first when nothing is typed yet. */
const POPULAR = ["BTC", "UBTC", "ETH", "UETH", "SOL", "USOL", "HYPE", "XRP", "UXRP", "DOGE", "SUI", "BNB", "AVAX", "LINK", "ENA", "PUMP"];
const popularity = (m: MarketOption) => {
  const i = POPULAR.indexOf(baseOf(m));
  return i < 0 ? POPULAR.length : i;
};

function rank(m: MarketOption, q: string): number {
  if (!q) return 0;
  const base = baseOf(m);
  const label = m.label.toUpperCase();
  if (base === q || label === q) return 0;
  if (base === `U${q}`) return 1;
  if (base.startsWith(q)) return 2;
  if (label.startsWith(q)) return 3;
  if (base.includes(q) || label.includes(q) || m.coin.toUpperCase() === q) return 4;
  return -1;
}

/** Searchable market list. Perps and spot pairs are marked clearly; arrow keys and Enter work. */
export function MarketPicker({ id, kind, value, markets, disabled, compact, onChange }: { id?: string; kind: "perp" | "spot" | "any"; value: string; markets: MarketOption[]; disabled?: boolean; compact?: boolean; onChange: (v: string) => void }) {
  const list = useMemo(() => markets.filter((m) => kind === "any" || m.kind === kind), [markets, kind]);
  const current = list.find((m) => m.coin === value);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"all" | "perp" | "spot">("all");
  const [hi, setHi] = useState(0);
  const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const results = useMemo(() => {
    const q = query.trim().toUpperCase().replace(/-PERP$|\/USDC$/, "");
    return list
      .filter((m) => tab === "all" || m.kind === tab)
      .map((m, i) => ({ m, r: rank(m, q), i }))
      .filter((x) => x.r >= 0)
      .sort((a, b) => a.r - b.r || popularity(a.m) - popularity(b.m) || (a.m.kind === b.m.kind ? a.i - b.i : a.m.kind === "perp" ? -1 : 1))
      .slice(0, 80)
      .map((x) => x.m);
  }, [list, query, tab]);

  useEffect(() => {
    if (!open) return;
    // The list floats above everything (fixed), placed under the box or above it when there is no room below.
    const r = trigger.current!.getBoundingClientRect();
    const width = Math.max(r.width, 280);
    const left = Math.min(r.left, window.innerWidth - width - 8);
    setPos(window.innerHeight - r.bottom < 340 && r.top > window.innerHeight - r.bottom ? { left, width, bottom: window.innerHeight - r.top + 6 } : { left, width, top: r.bottom + 6 });
    const close = (e: Event) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onResize = () => setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("scroll", close, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);
  useEffect(() => setHi(0), [query, tab]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: "nearest" });
  }, [hi]);

  const pick = (m: MarketOption) => {
    onChange(m.coin);
    setOpen(false);
    setQuery("");
    trigger.current?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") (e.preventDefault(), setHi((h) => Math.min(results.length - 1, h + 1)));
    else if (e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(0, h - 1)));
    else if (e.key === "Enter") (e.preventDefault(), results[hi] && pick(results[hi]!));
    else if (e.key === "Escape") (e.preventDefault(), setOpen(false), trigger.current?.focus());
  };
  const counts = { all: list.length, perp: list.filter((m) => m.kind === "perp").length, spot: list.filter((m) => m.kind === "spot").length };

  return (
    <div className="picker" ref={root}>
      <button
        id={id}
        ref={trigger}
        type="button"
        className="picker-trigger"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || (e.key.length === 1 && /\w/.test(e.key))) {
            e.preventDefault();
            if (e.key.length === 1) setQuery(e.key);
            setOpen(true);
          }
        }}
      >
        {current && !compact ? <span className={`kind ${current.kind}`}>{current.kind}</span> : null}
        <span className="val">{current ? current.label : value ? <span>{value}</span> : <span className="placeholder">Choose a market</span>}</span>
        <I.chevron />
      </button>
      {open && (
        <div className="picker-pop" role="dialog" aria-label="Choose a market" style={pos ?? { visibility: "hidden" }}>
          <div className="picker-search">
            <I.search />
            <input className="input" autoFocus placeholder={kind === "spot" ? "Search spot pairs, e.g. HYPE" : kind === "perp" ? "Search perps, e.g. ETH" : "Search, e.g. BTC or HYPE"} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey} spellCheck={false} />
          </div>
          {kind === "any" && (
            <div className="seg small" role="tablist">
              {(["all", "perp", "spot"] as const).map((t) => (
                <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
                  {t === "all" ? "All" : t === "perp" ? "Perps" : "Spot"} <span className="subtle num">{counts[t]}</span>
                </button>
              ))}
            </div>
          )}
          <div className="picker-list" role="listbox" ref={listRef}>
            {results.length === 0 && <div className="picker-empty">No market matches “{query}”.</div>}
            {results.map((m, i) => (
              <button
                key={m.coin}
                type="button"
                role="option"
                aria-selected={m.coin === value}
                data-i={i}
                className={`picker-opt ${i === hi ? "hi" : ""} ${m.coin === value ? "sel" : ""}`}
                onMouseEnter={() => setHi(i)}
                onClick={() => pick(m)}
              >
                <span className={`kind ${m.kind}`}>{m.kind}</span>
                <span className="lbl">{m.label}</span>
                {m.coin === value && <I.check className="sel-check" />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Allocations({ kind, value, markets, disabled, onChange }: { kind: "perp" | "spot"; value: Allocation[]; markets: MarketOption[]; disabled?: boolean; onChange: (v: Allocation[]) => void }) {
  const total = value.reduce((s, a) => s + (Number(a.weight) || 0), 0);
  const set = (i: number, patch: Partial<Allocation>) => onChange(value.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const over = total > 100.001;
  return (
    <div className="alloc">
      {value.map((a, i) => (
        <div className="alloc-row" key={i}>
          <MarketPicker kind={kind} compact value={a.coin} markets={markets} disabled={disabled} onChange={(coin) => set(i, { coin })} />
          <NumberInput value={a.weight} unit="%" min={0} max={100} disabled={disabled} showError={false} onChange={(weight) => set(i, { weight })} />
          <button type="button" className="icon-btn" title="Remove this coin" aria-label="Remove this coin" disabled={disabled} onClick={() => onChange(value.filter((_, j) => j !== i))}>
            <I.trash />
          </button>
        </div>
      ))}
      <div className="alloc-foot">
        <button type="button" className="btn sm" disabled={disabled} onClick={() => onChange([...value, { coin: "", weight: 0 }])}>
          <I.plus /> Add coin
        </button>
        <div className={`alloc-bar ${over ? "over" : ""}`} aria-hidden="true">
          <i style={{ width: `${Math.min(100, total)}%` }} />
        </div>
        <span className={`num ${over ? "warn" : "muted"}`} style={{ fontSize: 12.5 }}>
          {Number(total.toFixed(1))}%
        </span>
      </div>
    </div>
  );
}
