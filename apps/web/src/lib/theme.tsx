import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export type Theme = 'light' | 'dark' | 'system';
export const THEME_KEY = 'vision-theme';

function readStored(): Theme {
  try {
    const value = localStorage.getItem(THEME_KEY);
    if (value === 'light' || value === 'dark' || value === 'system') return value;
  } catch {
    /* storage blocked: follow the system */
  }
  return 'system';
}

function writeStored(theme: Theme): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* storage blocked: the choice lasts for this page view only */
  }
}

const systemQuery = () => window.matchMedia('(prefers-color-scheme: dark)');

function applyTheme(theme: Theme): boolean {
  const dark = theme === 'dark' || (theme === 'system' && systemQuery().matches);
  const root = document.documentElement;
  root.classList.toggle('dark', dark);
  // Set with the class. A stylesheet that has not been applied yet leaves color-scheme at
  // `normal`, and contrast is then scored against white.
  root.style.colorScheme = dark ? 'dark' : 'light';
  return dark;
}

interface ThemeContextValue {
  theme: Theme;
  resolved: 'light' | 'dark';
  setTheme: (theme: Theme) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(readStored);
  const [resolved, setResolved] = useState<'light' | 'dark'>(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light',
  );

  useEffect(() => {
    setResolved(applyTheme(theme) ? 'dark' : 'light');
    if (theme !== 'system') return;
    const query = systemQuery();
    const onChange = () => setResolved(applyTheme('system') ? 'dark' : 'light');
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    writeStored(next);
    setThemeState(next);
  }, []);

  const value = useMemo(() => ({ theme, resolved, setTheme }), [theme, resolved, setTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme needs a ThemeProvider');
  return ctx;
}
