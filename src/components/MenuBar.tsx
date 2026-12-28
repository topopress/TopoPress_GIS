import React, { useEffect, useRef, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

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
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  menus: MenuGroupSpec[];
}

export const MenuBar: React.FC<MenuBarProps> = ({
  projectName,
  theme,
  onToggleTheme,
  menus,
}) => {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenuId(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuId(null);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <header
      ref={barRef}
      className="h-9 flex items-center justify-between px-3 bg-slate-100 dark:bg-[#10151d] border-b border-slate-300 dark:border-slate-800 select-none shrink-0 z-30"
    >
      {/* Left: Brand mark + Windows-style menu strip */}
      <div className="flex items-center gap-1 min-w-0">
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

        <nav className="flex items-center overflow-x-auto no-scrollbar">
          {menus.map((menu) => {
            const isOpen = openMenuId === menu.id;
            return (
              <div key={menu.id} className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenuId(isOpen ? null : menu.id)}
                  onMouseEnter={() => {
                    if (openMenuId !== null) setOpenMenuId(menu.id);
                  }}
                  className={`px-2 py-1 text-xs font-medium rounded whitespace-nowrap transition-colors ${
                    isOpen
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-800'
                  }`}
                >
                  {menu.label}
                </button>

                {isOpen && (
                  <div className="absolute left-0 top-full mt-0.5 min-w-[235px] py-1 rounded-md bg-white dark:bg-[#171e29] border border-slate-300 dark:border-slate-700 shadow-xl z-50">
                    {menu.items.map((item) =>
                      item.divider ? (
                        <div
                          key={item.id}
                          className="my-1 border-t border-slate-200 dark:border-slate-800"
                        />
                      ) : (
                        <button
                          key={item.id}
                          type="button"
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
              </div>
            );
          })}
        </nav>
      </div>

      {/* Right: Current project title + Theme toggle */}
      <div className="flex items-center gap-3 shrink-0 pl-2">
        <span className="hidden xl:inline text-xs text-slate-500 dark:text-slate-400 truncate max-w-[240px]">
          {projectName}
        </span>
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
