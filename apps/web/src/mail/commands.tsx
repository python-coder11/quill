'use client';

import { Command, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export type MailCommand = {
  title: string;
  shortcut?: string;
  run: () => void;
  disabled?: boolean;
};

export function CommandPalette({
  commands,
  close,
}: {
  commands: MailCommand[];
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(0);
  const items = commands.filter(
    (item) =>
      !item.disabled &&
      item.title.toLowerCase().includes(search.trim().toLowerCase()),
  );
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    input.current?.focus();
    return () => element?.close();
  }, []);
  function run(item: MailCommand) {
    close();
    item.run();
  }
  return (
    <dialog
      ref={dialog}
      className="mail-dialog command-dialog"
      aria-label="Command palette"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="command-search">
        <Search size={19} />
        <input
          ref={input}
          aria-label="Find a command"
          placeholder="Find a command…"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setActive((index) =>
                items.length
                  ? (index +
                      (event.key === 'ArrowDown' ? 1 : -1) +
                      items.length) %
                    items.length
                  : 0,
              );
            } else if (event.key === 'Enter' && items[active]) {
              event.preventDefault();
              run(items[active]);
            }
          }}
        />
        <button
          className="icon-button"
          type="button"
          aria-label="Close commands"
          onClick={close}
        >
          <X size={17} />
        </button>
      </div>
      <div className="command-results">
        {!items.length && <p>No matching commands</p>}
        {items.map((item, index) => (
          <button
            className={index === active ? 'active' : ''}
            key={item.title}
            type="button"
            onClick={() => run(item)}
          >
            <Command size={15} />
            <span>{item.title}</span>
            {item.shortcut && <kbd>{item.shortcut}</kbd>}
          </button>
        ))}
      </div>
    </dialog>
  );
}
