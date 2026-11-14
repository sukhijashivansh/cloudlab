import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Icon } from './icons';

/* ---------------- Flash messages + dialogs ---------------- */

export type Option = { value: string; label: string };
export type Field = {
  k: string;
  label: string;
  type?: 'text' | 'number' | 'password' | 'select' | 'multiselect' | 'textarea' | 'checkbox' | 'info';
  options?: Option[] | (() => Promise<Option[]>);
  required?: boolean;
  placeholder?: string;
  help?: string;
  def?: any;
  show?: (v: Record<string, any>) => boolean;
  /** Text shown in an empty select instead of "Choose…". */
  emptyLabel?: string;
  /** Button beside a select that creates a resource and selects it (e.g. "Allocate Elastic IP"). */
  action?: { label: string; run: () => Promise<string> };
};
type FormReq = { title: string; fields: Field[]; submit?: string; intro?: React.ReactNode; run: (v: Record<string, any>) => Promise<any> };
type Flash = { id: number; type: 'success' | 'error' | 'info'; text: string };

const Ctx = createContext<{
  form: (r: FormReq) => Promise<boolean>;
  confirm: (title: string, body: React.ReactNode, danger?: string) => Promise<boolean>;
  flash: (type: Flash['type'], text: string) => void;
  modal: (render: (close: () => void) => React.ReactNode) => void;
}>(null as any);

export const useUI = () => useContext(Ctx);

export function UIProvider({ children }: { children: React.ReactNode }) {
  const [flashes, setFlashes] = useState<Flash[]>([]);
  const [dialog, setDialog] = useState<React.ReactNode>(null);
  const seq = useRef(0);

  const flash = useCallback((type: Flash['type'], text: string) => {
    const id = ++seq.current;
    setFlashes((f) => [...f, { id, type, text }]);
    if (type !== 'error') setTimeout(() => setFlashes((f) => f.filter((x) => x.id !== id)), 6000);
  }, []);

  const form = useCallback(
    (r: FormReq) =>
      new Promise<boolean>((resolve) => {
        const close = (ok: boolean) => (setDialog(null), resolve(ok));
        setDialog(<FormModal req={r} onClose={close} />);
      }),
    [],
  );

  const confirm = useCallback(
    (title: string, body: React.ReactNode, danger?: string) =>
      new Promise<boolean>((resolve) => {
        const close = (ok: boolean) => (setDialog(null), resolve(ok));
        setDialog(<ConfirmModal title={title} body={body} danger={danger} onClose={close} />);
      }),
    [],
  );

  const modal = useCallback((render: (close: () => void) => React.ReactNode) => {
    const close = () => setDialog(null);
    setDialog(<>{render(close)}</>);
  }, []);

  return (
    <Ctx.Provider value={{ form, confirm, flash, modal }}>
      <div className="flashbar">
        {flashes.map((f) => (
          <div key={f.id} className={`flash flash-${f.type}`}>
            <Icon name={f.type === 'success' ? 'status-positive' : f.type === 'error' ? 'status-negative' : 'status-info'} />
            <span>{f.text}</span>
            <button className="x" aria-label="Dismiss" onClick={() => setFlashes((all) => all.filter((x) => x.id !== f.id))}><Icon name="close" /></button>
          </div>
        ))}
      </div>
      {children}
      {dialog}
    </Ctx.Provider>
  );
}

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`}>
        <div className="modal-h">
          <h2>{title}</h2>
          <button className="x" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
        </div>
        <div className="modal-b">{children}</div>
        {footer && <div className="modal-f">{footer}</div>}
      </div>
    </div>
  );
}

function ConfirmModal({ title, body, danger, onClose }: { title: string; body: React.ReactNode; danger?: string; onClose: (ok: boolean) => void }) {
  const [typed, setTyped] = useState('');
  // Typed confirmation matches the action, like the console: "delete", "terminate", "release"…
  const word = danger ? danger.split(' ')[0].toLowerCase() : '';
  return (
    <Modal
      title={title}
      onClose={() => onClose(false)}
      footer={
        <>
          <button className="btn link" onClick={() => onClose(false)}>Cancel</button>
          <button className={`btn ${danger ? 'danger' : 'primary'}`} disabled={!!word && typed !== word} onClick={() => onClose(true)}>
            {danger || 'Confirm'}
          </button>
        </>
      }
    >
      <div className="confirm-body">{body}</div>
      {word && (
        <label className="field">
          <span>To confirm, type <b>{word}</b> in the field.</span>
          <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={word} />
        </label>
      )}
    </Modal>
  );
}

function FormModal({ req, onClose }: { req: FormReq; onClose: (ok: boolean) => void }) {
  const [v, setV] = useState<Record<string, any>>(() => Object.fromEntries(req.fields.map((f) => [f.k, f.def ?? (f.type === 'multiselect' ? [] : f.type === 'checkbox' ? false : '')])));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const missing = req.fields.filter((f) => f.required && (f.show?.(v) ?? true) && (v[f.k] === '' || v[f.k] == null || (Array.isArray(v[f.k]) && !v[f.k].length)));
    if (missing.length) return setErr(`Required: ${missing.map((m) => m.label).join(', ')}`);
    setBusy(true);
    setErr('');
    try {
      await req.run(v);
      onClose(true);
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={req.title}
      onClose={() => onClose(false)}
      footer={
        <>
          <button className="btn link" onClick={() => onClose(false)}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={submit}>{busy ? 'Working…' : req.submit || 'Create'}</button>
        </>
      }
    >
      {req.intro && <div className="intro">{req.intro}</div>}
      <form onSubmit={(e) => (e.preventDefault(), submit())}>
      {req.fields.filter((f) => f.show?.(v) ?? true).map((f) => (
        <FieldInput key={f.k} f={f} value={v[f.k]} onChange={(x) => setV((o) => ({ ...o, [f.k]: x }))} />
      ))}
        <button type="submit" hidden />
      </form>
      {err && <Alert type="error">{err}</Alert>}
    </Modal>
  );
}

export function useOptions(opts?: Field['options'], version = 0) {
  const [o, setO] = useState<Option[] | null>(Array.isArray(opts) ? opts : null);
  useEffect(() => {
    if (typeof opts === 'function') opts().then(setO).catch(() => setO([]));
    else setO(opts || []);
  }, [opts, version]);
  return o;
}

export function FieldInput({ f, value, onChange }: { f: Field; value: any; onChange: (v: any) => void }) {
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [actionErr, setActionErr] = useState('');
  const loaded = useOptions(f.options, version);
  const opts = loaded || [];
  const runAction = async () => {
    setBusy(true);
    setActionErr('');
    try {
      const v = await f.action!.run();
      setVersion((n) => n + 1);
      onChange(v);
    } catch (e: any) {
      setActionErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  if (f.type === 'info') return <div className="field-info">{f.label}</div>;
  if (f.type === 'checkbox')
    return (
      <label className="check">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} /> {f.label}
        {f.help && <small>{f.help}</small>}
      </label>
    );
  if (f.type === 'select') {
    const placeholder = loaded === null ? 'Loading…' : opts.length ? 'Choose…' : f.emptyLabel || 'No options available';
    return (
      <div className="field">
        <span>{f.label}{f.required && <i className="req"> *</i>}</span>
        {f.help && <small>{f.help}</small>}
        <div className="field-row">
          <Select value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="">{placeholder}</option>
            {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
          {f.action && <button type="button" className="btn" disabled={busy} onClick={runAction}>{busy ? <Icon name="spinner" /> : <Icon name="add" />}{f.action.label}</button>}
        </div>
        {actionErr && <Alert type="error">{actionErr}</Alert>}
      </div>
    );
  }
  return (
    <label className="field">
      <span>{f.label}{f.required && <i className="req"> *</i>}</span>
      {f.help && <small>{f.help}</small>}
      {f.type === 'multiselect' ? (
        <MultiSelect options={opts} value={value || []} onChange={onChange} />
      ) : f.type === 'textarea' ? (
        <textarea rows={6} value={value} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input type={f.type === 'number' || f.type === 'password' ? f.type : 'text'} value={value} placeholder={f.placeholder} onChange={(e) => onChange(e.target.value)} />
      )}
    </label>
  );
}

/* ---------------- Select (themed replacement for <select>) ---------------- */

type SelOpt = { value: string; label: string; desc?: string };
function textOf(n: React.ReactNode): string {
  if (n == null || typeof n === 'boolean') return '';
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(textOf).join('');
  if (React.isValidElement(n)) return textOf((n.props as any).children);
  return '';
}
function optionsOf(children: React.ReactNode): SelOpt[] {
  const out: SelOpt[] = [];
  const walk = (c: React.ReactNode) =>
    React.Children.forEach(c, (ch) => {
      if (!React.isValidElement(ch)) return;
      const p: any = ch.props;
      if (ch.type === 'option') {
        const text = textOf(p.children).replace(/\s+/g, ' ').trim();
        // Secondary details go on a second line: explicit data-desc, or whatever follows the first " · ".
        const cut = text.indexOf(' · ');
        const label = p['data-desc'] || cut < 0 ? text : text.slice(0, cut);
        const desc = p['data-desc'] || (cut < 0 ? undefined : text.slice(cut + 3));
        out.push({ value: String(p.value ?? text), label, desc });
      } else walk(p.children);
    });
  walk(children);
  return out;
}

/** Drop-in for <select>: same <option> children and onChange(e.target.value) shape, themed menu. */
export function Select({ value, onChange, children, className = '', disabled, style }: {
  value: string;
  onChange: (e: { target: { value: string } }) => void;
  children: React.ReactNode;
  className?: string;
  disabled?: boolean;
  style?: React.CSSProperties;
}) {
  const opts = optionsOf(children);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hl, setHl] = useState(0);
  const [pos, setPos] = useState<React.CSSProperties>({});
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const searchable = opts.length > 8;
  const shown = q ? opts.filter((o) => `${o.label} ${o.desc || ''}`.toLowerCase().includes(q.toLowerCase())) : opts;
  const current = opts.find((o) => o.value === String(value ?? ''));

  const place = useCallback(() => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom;
    const up = below < 260 && r.top > below;
    const room = (up ? r.top : below) - 12;
    setPos({ left: r.left, width: Math.max(r.width, 180), maxHeight: Math.min(340, room), ...(up ? { bottom: window.innerHeight - r.top + 2 } : { top: r.bottom + 2 }) });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    place();
    setHl(Math.max(0, shown.findIndex((o) => o.value === current?.value)));
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btn.current?.contains(t) && !menu.current?.contains(t)) setOpen(false);
    };
    const onScroll = (e: Event) => !menu.current?.contains(e.target as Node) && place();
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  useEffect(() => {
    if (!open) setQ('');
  }, [open]);

  useEffect(() => {
    menu.current?.querySelector('.hl')?.scrollIntoView({ block: 'nearest' });
  }, [hl, open]);

  const choose = (o: SelOpt) => {
    setOpen(false);
    btn.current?.focus();
    if (o.value !== String(value ?? '')) onChange({ target: { value: o.value } });
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) (e.preventDefault(), setOpen(true));
      return;
    }
    if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), setOpen(false), btn.current?.focus());
    else if (e.key === 'ArrowDown') (e.preventDefault(), setHl((h) => Math.min(shown.length - 1, h + 1)));
    else if (e.key === 'ArrowUp') (e.preventDefault(), setHl((h) => Math.max(0, h - 1)));
    else if (e.key === 'Enter') (e.preventDefault(), shown[hl] && choose(shown[hl]));
    else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <>
      <button
        ref={btn} type="button" disabled={disabled} style={style}
        className={`sel-btn ${className} ${open ? 'open' : ''}`}
        aria-haspopup="listbox" aria-expanded={open}
        onClick={() => setOpen(!open)} onKeyDown={onKey}
      >
        <span className={!current || current.value === '' ? 'ph' : ''} title={current?.desc ? `${current.label} · ${current.desc}` : current?.label}>{current?.label || 'Choose…'}</span>
        <Icon name="angle-down" size={14} />
      </button>
      {open && createPortal(
        <div ref={menu} className="sel-menu" style={pos} role="listbox" onKeyDown={onKey}>
          {searchable && (
            <div className="sel-search">
              <Icon name="search" size={14} />
              <input autoFocus value={q} placeholder="Filter options" onChange={(e) => (setQ(e.target.value), setHl(0))} />
            </div>
          )}
          {shown.length === 0 && <div className="sel-empty">No matches</div>}
          {shown.map((o, i) => (
            <div
              key={o.value + i} role="option" aria-selected={o.value === current?.value}
              className={`sel-opt ${i === hl ? 'hl' : ''} ${o.value === current?.value ? 'on' : ''} ${o.value === '' ? 'ph' : ''}`}
              onMouseEnter={() => setHl(i)} onMouseDown={(e) => (e.preventDefault(), choose(o))}
            >
              <span className="chk">{o.value === current?.value && <Icon name="status-positive" size={14} />}</span>
              <span className="txt" title={o.desc ? `${o.label} · ${o.desc}` : o.label}>
                <span className="t">{o.label}</span>
                {o.desc && <span className="d">{o.desc}</span>}
              </span>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

export function MultiSelect({ options, value, onChange }: { options: Option[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="multi">
      {options.length === 0 && <em className="muted">No options available</em>}
      {options.map((o) => (
        <label key={o.value} className="check">
          <input type="checkbox" checked={value.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((x) => x !== o.value))} />
          {o.label}
        </label>
      ))}
    </div>
  );
}

/* ---------------- Small building blocks ---------------- */

const STATUS_COLORS: Record<string, string> = {
  available: 'ok', running: 'ok', active: 'ok', attached: 'ok', healthy: 'ok', 'in-use': 'ok', associated: 'ok', READY: 'ok', ACTIVE: 'ok', completed: 'ok',
  pending: 'pend', provisioning: 'pend', initial: 'pend', stopping: 'pend', 'shutting-down': 'pend', attaching: 'pend', detaching: 'pend', creating: 'pend', 'pending-acceptance': 'pend', deleting: 'pend', waiting: 'pend', PROVISIONING: 'pend', draining: 'pend',
  stopped: 'off', detached: 'off', unused: 'off', deleted: 'off', terminated: 'off', blackhole: 'bad',
  failed: 'bad', unhealthy: 'bad', rejected: 'bad', error: 'bad', DELETING: 'pend',
  // RDS and DocumentDB
  'backing-up': 'pend', modifying: 'pend', rebooting: 'pend', starting: 'pend', upgrading: 'pend', renaming: 'pend', 'resetting-master-credentials': 'pend', migrating: 'pend', 'storage-optimization': 'pend',
  'inaccessible-encryption-credentials': 'bad', 'incompatible-parameters': 'bad', 'incompatible-restore': 'bad', 'storage-full': 'bad', 'in-sync': 'ok',
};
const STATUS_ICON: Record<string, string> = { ok: 'status-positive', bad: 'status-negative', pend: 'spinner', off: 'status-stopped' };
const STEADY_PENDING = new Set(['initial', 'pending-acceptance', 'waiting']);
export const Status = ({ s }: { s?: string }) => {
  const c = STATUS_COLORS[s || ''] || 'off';
  const icon = c === 'pend' && STEADY_PENDING.has(s || '') ? 'status-info' : STATUS_ICON[c];
  const label = (s || '-').replace(/^[A-Z_]+$/, (x) => x.charAt(0) + x.slice(1).toLowerCase()).replace(/-/g, ' ');
  return <span className={`status ${c}`}><Icon name={icon} />{label.charAt(0).toUpperCase() + label.slice(1)}</span>;
};

export function Alert({ type = 'info', children }: { type?: 'info' | 'error' | 'warn' | 'ok'; children: React.ReactNode }) {
  const icon = { info: 'status-info', error: 'status-negative', warn: 'status-warning', ok: 'status-positive' }[type];
  return <div className={`alert ${type}`}><Icon name={icon} /><div>{children}</div></div>;
}

export const Copy = ({ text }: { text?: string }) =>
  text ? (
    <span className="copy" title="Copy" onClick={(e) => (e.stopPropagation(), navigator.clipboard.writeText(text))}>
      {text}<Icon name="copy" size={14} />
    </span>
  ) : <>-</>;

export function KV({ items, cols = 3 }: { items: [string, React.ReactNode][]; cols?: number }) {
  return (
    <div className="kv" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
      {items.map(([k, v], i) => (
        <div key={k} className={i % cols === 0 ? 'col-start' : ''}>
          <div className="k">{k}</div>
          <div className="v">{v === '' || v == null ? '-' : v}</div>
        </div>
      ))}
    </div>
  );
}

export function Tabs({ tabs }: { tabs: [string, React.ReactNode][] }) {
  const [i, setI] = useState(0);
  return (
    <div className="tabs">
      <div className="tab-h">
        {tabs.map(([t], n) => (
          <button key={t} className={n === i ? 'on' : ''} onClick={() => setI(n)}>{t}</button>
        ))}
      </div>
      <div className="tab-b">{tabs[Math.min(i, tabs.length - 1)]?.[1]}</div>
    </div>
  );
}

export function Container({ title, actions, children, desc, footer, footerAlign }: { title: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; desc?: React.ReactNode; footer?: React.ReactNode; footerAlign?: 'left' | 'center' }) {
  return (
    <section className="container">
      <header>
        <div>
          <h3>{title}</h3>
          {desc && <p className="muted">{desc}</p>}
        </div>
        <div className="row">{actions}</div>
      </header>
      <div className="body">{children}</div>
      {footer && <div className={`footer ${footerAlign === 'left' ? 'left' : ''}`}>{footer}</div>}
    </section>
  );
}

export function SimpleTable<T>({ rows, cols, empty = 'Nothing here yet' }: { rows: T[]; cols: [string, (r: T, i: number) => React.ReactNode][]; empty?: string }) {
  return (
    <div className="simple"><table className="tbl">
      <thead>
        <tr>{cols.map(([h]) => <th key={h}>{h}</th>)}</tr>
      </thead>
      <tbody>
        {rows.length === 0 && (
          <tr><td colSpan={cols.length} className="empty">{empty}</td></tr>
        )}
        {rows.map((r, i) => (
          <tr key={i}>{cols.map(([h, f]) => <td key={h}>{f(r, i)}</td>)}</tr>
        ))}
      </tbody>
    </table></div>
  );
}

export function Dropdown({ label, items, primary }: { label: string; primary?: boolean; items: { label: string; onClick: () => void; disabled?: boolean; divider?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  return (
    <div className="dropdown" ref={ref}>
      <button className={`btn ${primary ? 'primary' : ''}`} onClick={() => setOpen(!open)}>{label} <Icon name="caret-down" /></button>
      {open && (
        <div className="menu">
          {items.map((it, i) =>
            it.divider ? <hr key={i} /> : (
              <button key={i} disabled={it.disabled} onClick={() => (setOpen(false), it.onClick())}>{it.label}</button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

export function SplitButton({ label, onClick, items }: { label: string; onClick: () => void; items: { label: string; onClick: () => void }[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  return (
    <div className="dropdown split-btn" ref={ref}>
      <button className="btn primary" onClick={onClick}>{label}</button>
      <button className="btn primary" aria-label="More options" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="caret-down" /></button>
      {open && (
        <div className="menu" style={{ left: 0, right: 'auto' }}>
          {items.map((it) => <button key={it.label} onClick={() => (setOpen(false), it.onClick())}>{it.label}</button>)}
        </div>
      )}
    </div>
  );
}

export const RLink = ({ to, children }: { to: string; children: React.ReactNode }) => (
  <Link className="rlink" to={to} onClick={(e) => e.stopPropagation()}>{children}</Link>
);

/* ---------------- Resource list page (table + split detail) ---------------- */

export type Col<T> = { h: string; r: (x: T) => React.ReactNode; s?: (x: T) => string };
export type Action<T> = { label: string; run: (sel: T[], reload: () => void) => any; enabled?: (sel: T[]) => boolean; divider?: boolean };

const VANISH_MS = 7000;

export function ResourcePage<T>(p: {
  title: string;
  desc?: React.ReactNode;
  load: () => Promise<T[]>;
  rowKey: (x: T) => string;
  cols: Col<T>[];
  create?: { label: string; run: (reload: () => void) => any };
  actions?: Action<T>[];
  detail?: (x: T, reload: () => void) => React.ReactNode;
  detailTitle?: (x: T) => React.ReactNode;
  poll?: number;
  multi?: boolean;
  initialFilter?: string;
  /** Dropdown filter on one attribute, e.g. instance state. Values listed in this order. */
  facet?: { label: string; of: (x: T) => string; values: string[] };
  /** Rows that are on their way out (terminated, deleted): they blink and vanish within 7 s. */
  gone?: (x: T) => boolean;
}) {
  const { flash } = useUI();
  const [allRows, setRows] = useState<T[] | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [filter, setFilter] = useState(p.initialFilter || new URLSearchParams(location.search).get('q') || '');
  const [err, setErr] = useState('');
  const loadRef = useRef(p.load);
  loadRef.current = p.load;
  const goneRef = useRef(p.gone);
  goneRef.current = p.gone;
  const keyRef = useRef(p.rowKey);
  keyRef.current = p.rowKey;
  // When each row was first seen gone. Rows already gone on the first load count as long gone.
  const goneSince = useRef(new Map<string, number>());
  const loadedOnce = useRef(false);
  const [tick, setTick] = useState(0);

  const reload = useCallback(async () => {
    try {
      const data = await loadRef.current();
      const gone = goneRef.current;
      if (gone) {
        const now = Date.now();
        for (const r of data) {
          const k = keyRef.current(r);
          if (gone(r) && !goneSince.current.has(k)) goneSince.current.set(k, loadedOnce.current ? now : 0);
        }
      }
      loadedOnce.current = true;
      setRows(data);
      setErr('');
    } catch (e: any) {
      setErr(e.message);
      setRows([]);
    }
  }, []);

  useEffect(() => {
    reload();
    const t = setInterval(reload, p.poll || 8000);
    return () => clearInterval(t);
  }, [reload, p.poll]);

  const sinceGone = (r: T) => Date.now() - (goneSince.current.get(p.rowKey(r)) ?? 0);
  const rows = useMemo(() => (allRows && p.gone ? allRows.filter((r) => !p.gone!(r) || sinceGone(r) < VANISH_MS) : allRows), [allRows, tick]);
  // Re-render as soon as the next vanishing row's 7 s are up.
  useEffect(() => {
    if (!rows || !p.gone) return;
    const left = rows.filter((r) => p.gone!(r)).map((r) => VANISH_MS - sinceGone(r));
    if (!left.length) return;
    const t = setTimeout(() => setTick((x) => x + 1), Math.max(50, Math.min(...left) + 30));
    return () => clearTimeout(t);
  }, [rows]);

  const [sort, setSort] = useState<{ i: number; dir: 1 | -1 } | null>(null);
  const [facetVal, setFacetVal] = useState('');
  const shown = useMemo(() => {
    if (!rows) return [];
    const f = filter.toLowerCase().trim();
    let out = f ? rows.filter((r) => JSON.stringify(r).toLowerCase().includes(f)) : rows;
    if (p.facet && facetVal) out = out.filter((r) => p.facet!.of(r) === facetVal);
    if (sort) {
      const c = p.cols[sort.i];
      const key = (r: T) => (c.s ? c.s(r) : nodeText(c.r(r)));
      out = [...out].sort((a, b) => key(a).localeCompare(key(b), undefined, { numeric: true }) * sort.dir);
    }
    return out;
  }, [rows, filter, sort, p.cols, facetVal]);

  const selected = (rows || []).filter((r) => sel.includes(p.rowKey(r)));
  const toggle = (k: string) => setSel((s) => (p.multi ? (s.includes(k) ? s.filter((x) => x !== k) : [...s, k]) : s[0] === k ? [] : [k]));
  const allOn = shown.length > 0 && shown.every((r) => sel.includes(p.rowKey(r)));

  const runAction = async (a: Action<T>) => {
    try {
      const r = await a.run(selected, reload);
      if (r !== false && r !== undefined) flash('success', typeof r === 'string' ? r : `${a.label}: done`);
      reload();
    } catch (e: any) {
      flash('error', e.message);
    }
  };

  return (
    <div className="page">
      <section className="container">
        <header>
          <div>
            <h1 style={{ fontSize: 22 }}>
              {p.title} <span className="count">({rows ? (sel.length ? `${sel.length}/${rows.length}` : rows.length) : '…'})</span>
            </h1>
            {p.desc && <p className="muted">{p.desc}</p>}
          </div>
          <div className="row">
            <button className="btn icon" title="Refresh" aria-label="Refresh" onClick={reload}><Icon name="refresh" /></button>
            {p.actions && p.actions.length > 0 && (
              <Dropdown
                label="Actions"
                items={p.actions.map((a) => ({ label: a.label, divider: a.divider, disabled: a.enabled ? !a.enabled(selected) : selected.length === 0, onClick: () => runAction(a) }))}
              />
            )}
            {p.create && <button className="btn primary" onClick={() => p.create!.run(reload)}>{p.create.label}</button>}
          </div>
        </header>
        <div className="tbl-tools">
          <div className="search-wrap">
            <Icon name="search" />
            <input className="search" placeholder={`Find ${p.title.toLowerCase()}`} value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
          {p.facet && (
            <div className="facet">
              <Select value={facetVal} onChange={(e) => setFacetVal(e.target.value)}>
                <option value="">{`All ${p.facet.label.toLowerCase()}s (${rows?.length ?? 0})`}</option>
                {p.facet.values.map((v) => {
                  const n = (rows || []).filter((r) => p.facet!.of(r) === v).length;
                  return <option key={v} value={v}>{`${v.charAt(0).toUpperCase()}${v.slice(1).replace(/-/g, ' ')} (${n})`}</option>;
                })}
              </Select>
            </div>
          )}
          {(filter || facetVal) && (
            <>
              <span className="muted" style={{ margin: 0 }}>{shown.length} match{shown.length === 1 ? '' : 'es'}</span>
              <button className="btn link sm" onClick={() => { setFilter(''); setFacetVal(''); }}>Clear filters</button>
            </>
          )}
        </div>
        {err && <div style={{ padding: '0 20px' }}><Alert type="error">{err}</Alert></div>}
        <div className="tbl-wrap">
          <table className="tbl selectable">
            <thead>
              <tr>
                <th style={{ width: 44 }}>
                  {p.multi && <input type="checkbox" aria-label="Select all" checked={allOn} onChange={() => setSel(allOn ? [] : shown.map(p.rowKey))} />}
                </th>
                {p.cols.map((c, i) => (
                  <th key={c.h} className="sortable" onClick={() => setSort((s) => (s?.i === i ? (s.dir === 1 ? { i, dir: -1 } : null) : { i, dir: 1 }))}>
                    {c.h}
                    {sort?.i === i && <Icon name={sort.dir === 1 ? 'angle-down' : 'angle-down'} size={12} className={sort.dir === -1 ? 'flip' : ''} />}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows === null && (
                <tr><td colSpan={p.cols.length + 1} className="empty"><Icon name="spinner" /> Loading {p.title.toLowerCase()}</td></tr>
              )}
              {rows && shown.length === 0 && (
                <tr><td colSpan={p.cols.length + 1} className="empty">
                  <b>No {p.title.toLowerCase()}</b>
                  {filter || facetVal ? 'Nothing matches the filters.' : `You don't have any ${p.title.toLowerCase()} yet.`}
                  {!filter && p.create && <div style={{ marginTop: 12 }}><button className="btn" onClick={() => p.create!.run(reload)}>{p.create.label}</button></div>}
                </td></tr>
              )}
              {shown.map((r) => {
                const k = p.rowKey(r);
                const on = sel.includes(k);
                return (
                  <tr
                    key={k}
                    className={`${on ? 'sel' : ''} ${p.gone?.(r) ? 'vanishing' : ''}`}
                    style={p.gone?.(r) ? { animationDelay: `-${sinceGone(r)}ms` } : undefined}
                    onClick={() => toggle(k)}
                  >
                    <td><input type={p.multi ? 'checkbox' : 'radio'} readOnly checked={on} /></td>
                    {p.cols.map((c) => <td key={c.h}>{c.r(r)}</td>)}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      {p.detail && selected.length === 1 && (
        <section className="split-panel">
          <header>
            <h2>{p.detailTitle ? p.detailTitle(selected[0]) : p.rowKey(selected[0])}</h2>
            <button className="x" aria-label="Close details" onClick={() => setSel([])}><Icon name="close" /></button>
          </header>
          <div className="body">{p.detail(selected[0], reload)}</div>
        </section>
      )}
      {p.detail && selected.length !== 1 && rows && rows.length > 0 && (
        <div className="split-panel hint">{selected.length > 1 ? `${selected.length} resources selected` : 'Select a resource above to see its details.'}</div>
      )}
    </div>
  );
}

/** Best-effort plain text of a rendered cell, used for sorting. */
function nodeText(n: React.ReactNode): string {
  if (n == null || typeof n === 'boolean') return '';
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(nodeText).join('');
  if (React.isValidElement(n)) {
    const pr: any = n.props;
    return pr.text ?? pr.s ?? nodeText(pr.children);
  }
  return '';
}

export const tagsTable = (tags?: { Key?: string; Value?: string }[]) => (
  <SimpleTable rows={tags || []} cols={[['Key', (t) => t.Key], ['Value', (t) => t.Value]]} empty="No tags" />
);
