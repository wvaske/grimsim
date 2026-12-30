import { useEffect, useMemo, useRef, useState } from 'react';

export interface PickOption {
  id: string;
  label: string;
  group: string;
  count: number;
}

/**
 * A box to type an attribute's name into, with the list of them under it. Opening it (a click, the
 * arrow, the keyboard) shows the whole list at the attribute chosen now; typing narrows the list.
 */
export function AttrPicker({ options, value, onChange, unknown, title, things }: { options: PickOption[]; value: string; onChange: (name: string) => void; unknown?: boolean; title?: string; /** What is counted: "items", "constellations". */ things: string }) {
  const [open, setOpen] = useState(false);
  /** Whether something was typed since the list opened: only then is the list narrowed. */
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(-1);
  const list = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => {
    const words = typed ? value.toLowerCase().split(/\s+/).filter(Boolean) : [];
    return words.length ? options.filter((o) => words.every((w) => o.label.toLowerCase().includes(w) || o.group.toLowerCase().includes(w))) : options;
  }, [options, value, typed]);
  const current = useMemo(() => shown.findIndex((o) => o.label.toLowerCase() === value.trim().toLowerCase()), [shown, value]);
  const show = () => {
    if (open) return;
    setTyped(false);
    setActive(-1);
    setOpen(true);
  };
  // the list starts at what is chosen, and follows the keyboard
  useEffect(() => {
    if (!open) return;
    const at = active >= 0 ? active : current;
    list.current?.querySelector(`[data-i="${at}"]`)?.scrollIntoView({ block: active >= 0 ? 'nearest' : 'center' });
  }, [open, active, current, typed]);
  const pick = (o: PickOption) => {
    onChange(o.label);
    setOpen(false);
  };
  return (
    <div className="attrpick">
      <input
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        className={unknown ? 'unknown' : ''}
        placeholder="type an attribute…"
        aria-label="Attribute"
        title={title}
        value={value}
        onFocus={show}
        onClick={show}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          onChange(e.target.value);
          setTyped(true);
          setActive(-1);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!open) return show();
            const from = active >= 0 ? active : current;
            setActive(Math.max(0, Math.min(shown.length - 1, from + (e.key === 'ArrowDown' ? 1 : -1))));
          } else if (e.key === 'Enter' && open && shown[active]) {
            e.preventDefault();
            pick(shown[active]);
          } else if (e.key === 'Escape' && open) {
            e.preventDefault();
            setOpen(false);
          }
        }}
      />
      <button
        type="button"
        className="ghost drop"
        tabIndex={-1}
        aria-label="Show the list of attributes"
        // the box keeps the focus, so the list stays open
        onMouseDown={(e) => {
          e.preventDefault();
          if (open) setOpen(false);
          else {
            (e.currentTarget.previousElementSibling as HTMLInputElement).focus();
            show();
          }
        }}
      >
        ▾
      </button>
      {open && (
        <div className="attrlist" role="listbox" ref={list} onMouseDown={(e) => e.preventDefault()}>
          {shown.map((o, i) => (
            <div key={o.id}>
              {(i === 0 || shown[i - 1].group !== o.group) && <div className="group">{o.group}</div>}
              <div role="option" data-i={i} aria-selected={i === current} className={'opt' + (i === current ? ' cur' : '') + (i === active ? ' active' : '')} onClick={() => pick(o)}>
                <span>{o.label}</span>
                <small>{o.count}</small>
              </div>
            </div>
          ))}
          {!shown.length && <div className="group">No attribute of this name on any of the {things}.</div>}
        </div>
      )}
    </div>
  );
}
