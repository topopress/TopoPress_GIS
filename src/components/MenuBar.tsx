import React, { useEffect, useRef, useState } from 'react';
import { Check, Moon, Pencil, Sun } from 'lucide-react';

export interface MenuItemSpec {
  id: string;
  label: string;
  shortcut?: string;
  checked?: boolean;
  disabled?: boolean;
  divider?: boolean;
  onClick?: () => void;
}

export interface MenuGroupSpec {
  id: string;
  label: string;
  items: MenuItemSpec[];
}

interface MenuBarProps {
  projectName: string;
  onRenameProject: (nextName: string) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  menus: MenuGroupSpec[];
}

export const MenuBar: React.FC<MenuBarProps> = ({
  projectName,
  onRenameProject,
  theme,
  onToggleTheme,
  menus,
}) => {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [dropdownPos, setDropdownPos] = useState<{ left: number; top: number } | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(projectName);
  const barRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editingName) setNameDraft(projectName);
  }, [projectName, editingName]);

  const startRename = () => {
    setNameDraft(projectName);
    setEditingName(true);
    setTimeout(() => {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    }, 10);
  };

  const commitRename = () => {
    const trimmed = nameDraft.trim();
    if (trimmed && trimmed !== projectName) {
      onRenameProject(trimmed);
    }
    setEditingName(false);
  };

  const openMenuAt = (menuId: string) => {
    const btn = btnRefs.current[menuId];
    if (btn) {
      const rect = btn.getBoundingClientRect();
      const maxLeft = Math.max(8, window.innerWidth - 260);
      setDropdownPos({
        left: Math.min(rect.left, maxLeft),
        top: rect.bottom + 2,
      });
    }
    setOpenMenuId(menuId);
  };

  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      const inBar = barRef.current?.contains(target) ?? false;
      const inDrop = dropdownRef.current?.contains(target) ?? false;
      if (!inBar && !inDrop) {
        setOpenMenuId(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuId(null);
    };
    const onResize = () => setOpenMenuId(null);

    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  const activeMenu = menus.find((m) => m.id === openMenuId) ?? null;

  return (
    <header
      ref={barRef}
      className="relative h-9 flex items-center justify-between px-3 bg-slate-100 dark:bg-[#10151d] border-b border-slate-300 dark:border-slate-800 select-none shrink-0 z-40 overflow-visible"
    >
      {/* Left: Brand mark + Windows-style menu strip */}
      <div className="flex items-center gap-1 min-w-0 overflow-visible">
        <div className="flex items-center gap-2 pr-3 mr-1 border-r border-slate-300 dark:border-slate-800 shrink-0">
          <svg
            viewBox="0 0 20 20"
            className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
          >
            <path d="M2 15 L7 5 L11 11 L14 7 L18 15 Z" strokeLinejoin="round" />
            <path d="M2 17.5 H18" strokeLinecap="round" />
          </svg>
          <span className="text-[13px] font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            TopoPress GIS
          </span>
        </div>

        <nav className="flex items-center flex-nowrap overflow-visible">
          {menus.map((menu) => {
            const isOpen = openMenuId === menu.id;
            return (
              <div key={menu.id} className="relative">
                <button
                  ref={(el) => {
                    btnRefs.current[menu.id] = el;
                  }}
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={isOpen}
                  onClick={() => {
                    if (isOpen) setOpenMenuId(null);
                    else openMenuAt(menu.id);
                  }}
                  onMouseEnter={() => {
                    if (openMenuId !== null && openMenuId !== menu.id) {
                      openMenuAt(menu.id);
                    }
                  }}
                  className={`px-2 py-1 text-xs font-medium rounded whitespace-nowrap transition-colors ${
                    isOpen
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-800'
                  }`}
                >
                  {menu.label}
                </button>
              </div>
            );
          })}
        </nav>
      </div>

      {/* Fixed-position dropdown portal so menus are never clipped by any overflow container */}
      {activeMenu && dropdownPos && (
        <div
          ref={dropdownRef}
          role="menu"
          style={{ left: dropdownPos.left, top: dropdownPos.top }}
          className="fixed min-w-[245px] py-1 rounded-md bg-white dark:bg-[#171e29] border border-slate-300 dark:border-slate-700 shadow-2xl z-[100]"
        >
          {activeMenu.items.map((item) =>
            item.divider ? (
              <div
                key={item.id}
                className="my-1 border-t border-slate-200 dark:border-slate-800"
              />
            ) : (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={() => {
                  setOpenMenuId(null);
                  item.onClick?.();
                }}
                className={`w-full flex items-center justify-between gap-4 px-3 py-1.5 text-left text-xs transition-colors ${
                  item.disabled
                    ? 'text-slate-400 dark:text-slate-600 cursor-not-allowed'
                    : 'text-slate-800 dark:text-slate-200 hover:bg-emerald-600 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2 whitespace-nowrap">
                  <span className="w-3 text-[11px] font-mono">
                    {item.checked ? '✓' : ''}
                  </span>
                  {item.label}
                </span>
                {item.shortcut && (
                  <span className="text-[10.5px] font-mono opacity-70 whitespace-nowrap">
                    {item.shortcut}
                  </span>
                )}
              </button>
            )
          )}
        </div>
      )}

      {/* Right: Editable Project Title + Theme toggle */}
      <div className="flex items-center gap-2 shrink-0 pl-2">
        {editingName ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              commitRename();
            }}
            className="flex items-center gap-1"
          >
            <input
              ref={nameInputRef}
              type="text"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setNameDraft(projectName);
                  setEditingName(false);
                }
              }}
              aria-label="Project name"
              className="w-44 px-2 py-0.5 text-xs rounded bg-white dark:bg-slate-900 border border-emerald-500 text-slate-900 dark:text-slate-100 focus:outline-none"
            />
            <button
              type="submit"
              onMouseDown={(e) => e.preventDefault()}
              title="Save project name"
              className="p-1 rounded bg-emerald-600 text-white hover:bg-emerald-500"
            >
              <Check className="w-3 h-3" />
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={startRename}
            title="Click to rename project"
            className="hidden md:inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white border border-transparent hover:border-slate-300 dark:hover:border-slate-700 max-w-[240px] transition-colors group"
          >
            <span className="truncate font-medium">{projectName}</span>
            <Pencil className="w-3 h-3 opacity-50 group-hover:opacity-100 shrink-0" />
          </button>
        )}

        <button
          type="button"
          onClick={onToggleTheme}
          title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          className="flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
        >
          {theme === 'dark' ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5 text-slate-600" />}
          <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
        </button>
      </div>
    </header>
  );
};

