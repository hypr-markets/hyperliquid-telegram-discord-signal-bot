import { useEffect, useMemo, useState } from "react";
import type { Allocation, ConfigField } from "@hypr/core";
import type { MarketOption } from "../shared.ts";

type Values = Record<string, unknown>;

/** Draws the settings form from the app's field list. */
export function Fields({ fields, values, markets, onChange, disabled }: { fields: ConfigField[]; values: Values; markets: MarketOption[]; onChange: (key: string, value: unknown) => void; disabled?: boolean }) {
  const visible = fields.filter((f) => !f.showIf || values[f.showIf.key] === f.showIf.equals);
  const groups: { name: string | undefined; fields: ConfigField[] }[] = [];
  for (const f of visible) {
    const last = groups[groups.length - 1];
    if (last && last.name === f.group) last.fields.push(f);
    else groups.push({ name: f.group, fields: [f] });
  }
  return (
    <div className={`fields ${disabled ? "disabled-form" : ""}`}>
      {groups.map((g, i) => (
        <div key={i} className="fields">
          {g.name && <h3 className="group-title">{g.name}</h3>}
          {g.fields.map((f) => (
            <Field key={f.key} field={f} value={values[f.key]} markets={markets} onChange={(v) => onChange(f.key, v)} />
          ))}
        </div>
      ))}
    </div>
  );
}

function Field({ field: f, value, markets, onChange }: { field: ConfigField; value: unknown; markets: MarketOption[]; onChange: (v: unknown) => void }) {
  if (f.type === "toggle") {
    return (
      <div className="field">
        <label className="toggle">
          <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />
          {f.label}
        </label>
        {f.help && <div className="help">{f.help}</div>}
      </div>
    );
  }
  return (
    <div className="field">
      <label htmlFor={f.key}>{f.label}</label>
      {f.type === "number" && <NumberInput id={f.key} value={value as number} unit={f.unit} min={f.min} max={f.max} step={f.step} onChange={onChange} />}
      {(f.type === "text" || f.type === "address") &&
        (f.type === "text" && f.multiline ? (
          <textarea id={f.key} className="input" rows={5} value={String(value ?? "")} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value)} />
        ) : (
          <input id={f.key} className="input" value={String(value ?? "")} placeholder={f.placeholder} spellCheck={false} onChange={(e) => onChange(e.target.value.trim())} />
        ))}
      {f.type === "secret" && <input id={f.key} className="input" type="password" autoComplete="off" value={String(value ?? "")} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value.trim())} />}
      {f.type === "select" && (
        <select id={f.key} className="select" value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
          {f.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      {f.type === "market" && <MarketSelect id={f.key} kind={f.kind} value={String(value ?? "")} markets={markets} onChange={onChange} />}
      {f.type === "allocations" && <Allocations kind={f.kind} value={(value as Allocation[]) ?? []} markets={markets} onChange={onChange} />}
      {f.help && <div className="help">{f.help}</div>}
    </div>
  );
}

export function NumberInput({ id, value, unit, min, max, step, onChange }: { id?: string; value: number; unit?: string; min?: number; max?: number; step?: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(value == null ? "" : String(value));
  useEffect(() => {
    if (Number(text) !== value) setText(value == null ? "" : String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <div className="input-wrap">
      <input
        id={id}
        className="input num"
        inputMode="decimal"
        value={text}
        style={unit ? { paddingRight: 12 + unit.length * 8 } : undefined}
        onChange={(e) => {
          const t = e.target.value.replace(",", ".");
          setText(t);
          const n = Number(t);
          if (t.trim() !== "" && Number.isFinite(n)) onChange(n);
        }}
        onBlur={() => {
          let n = Number(text);
          if (!Number.isFinite(n) || text.trim() === "") n = value ?? 0;
          if (min != null && n < min) n = min;
          if (max != null && n > max) n = max;
          setText(String(n));
          onChange(n);
        }}
        step={step}
      />
      {unit && <span className="unit">{unit}</span>}
    </div>
  );
}

function MarketSelect({ id, kind, value, markets, onChange }: { id?: string; kind: "perp" | "spot" | "any"; value: string; markets: MarketOption[]; onChange: (v: string) => void }) {
  const list = useMemo(() => markets.filter((m) => kind === "any" || m.kind === kind), [markets, kind]);
  const current = list.find((m) => m.coin === value);
  const [text, setText] = useState(current?.label ?? value);
  useEffect(() => setText(current?.label ?? value), [current?.label, value]);
  const listId = `${id ?? "m"}-${kind}-list`;
  return (
    <>
      <input
        id={id}
        className="input"
        list={listId}
        value={text}
        placeholder={kind === "spot" ? "e.g. HYPE/USDC" : "e.g. BTC-PERP"}
        onChange={(e) => {
          setText(e.target.value);
          const t = e.target.value.trim().toUpperCase();
          const hit = list.find((m) => m.label.toUpperCase() === t || m.coin.toUpperCase() === t || m.label.toUpperCase() === `${t}-PERP` || m.label.toUpperCase() === `${t}/USDC` || m.label.toUpperCase() === `U${t}/USDC`);
          if (hit) onChange(hit.coin);
        }}
        onBlur={() => setText(list.find((m) => m.coin === value)?.label ?? value)}
      />
      <datalist id={listId}>
        {list.map((m) => (
          <option key={m.coin} value={m.label} />
        ))}
      </datalist>
    </>
  );
}

function Allocations({ kind, value, markets, onChange }: { kind: "perp" | "spot"; value: Allocation[]; markets: MarketOption[]; onChange: (v: Allocation[]) => void }) {
  const total = value.reduce((s, a) => s + (Number(a.weight) || 0), 0);
  const set = (i: number, patch: Partial<Allocation>) => onChange(value.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  return (
    <div className="fields" style={{ gap: 6 }}>
      {value.map((a, i) => (
        <div className="alloc-row" key={i}>
          <MarketSelect kind={kind} value={a.coin} markets={markets} onChange={(coin) => set(i, { coin })} />
          <NumberInput value={a.weight} unit="%" min={0} max={100} onChange={(weight) => set(i, { weight })} />
          <button className="icon-btn" title="Remove" onClick={() => onChange(value.filter((_, j) => j !== i))}>
            ×
          </button>
        </div>
      ))}
      <div className="row" style={{ justifyContent: "space-between" }}>
        <button className="btn" onClick={() => onChange([...value, { coin: "", weight: 0 }])}>
          Add coin
        </button>
        <span className={`num ${Math.abs(total - 100) > 0.01 ? "warn" : "up"}`}>Total {total.toFixed(1)}%</span>
      </div>
    </div>
  );
}
