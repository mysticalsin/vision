import type { LlmProviderId } from '@vision/core';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  KeyRound,
  Layers,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { ApiError, api } from '@/lib/api';

export interface StudioModelStatus {
  saved: boolean;
  provider: LlmProviderId | null;
  source: 'landing' | 'bid' | null;
}

export interface StudioModelPanelProps {
  /** Optional status preloaded from `/api/landing-pages/studio/sources`. */
  initialStatus?: StudioModelStatus | null;
  onStatusChange?: (status: StudioModelStatus) => void;
}

const STUDIO_PROVIDERS: readonly {
  id: LlmProviderId;
  label: string;
  modelNote: string;
  placeholder: string;
}[] = [
  {
    id: 'anthropic',
    label: 'Anthropic (Claude Opus)',
    modelNote: 'Editorial narrative synthesis & multi-pass craft polish',
    placeholder: 'sk-ant-…',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    modelNote: 'Structured multi-source distillation & layout synthesis',
    placeholder: 'AIza…',
  },
];

const ACTIVE_DESIGN_SKILLS: readonly {
  name: string;
  scope: string;
}[] = [
  {
    name: 'frontend-design',
    scope: 'Distinct editorial composition, typographic scale, and bespoke surface craft.',
  },
  {
    name: 'web-design-guidelines',
    scope: 'WCAG AA contrast verification, semantic landmarks, keyboard flow, and viewport safety.',
  },
  {
    name: 'ui-ux-pro-max',
    scope: 'Brand-faithful token hierarchy, clear evidence cards, and balanced visual density.',
  },
  {
    name: 'impeccable',
    scope: 'Progressive disclosure, working-memory discipline, and automated multi-pass critique.',
  },
  {
    name: 'motion-replica',
    scope: 'GPU-composited choreography with strict prefers-reduced-motion parity.',
  },
];

const INSTALLED_STACK = ['motion', 'lenis', 'three', 'Playwright', 'CDP', 'pixelmatch'] as const;

const selectClass =
  'h-11 w-full min-w-0 rounded-xl border border-input bg-card px-3.5 text-sm text-foreground transition-[border-color,box-shadow] duration-150 focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring';

export function studioModelStatusLabel(status: StudioModelStatus | null): string {
  if (!status || !status.saved || !status.provider) {
    return 'Deterministic mode';
  }
  if (status.source === 'bid') {
    return 'Using Bid Pipeline key';
  }
  return status.provider === 'anthropic' ? 'Anthropic (Claude Opus) connected' : 'Gemini connected';
}

export function engineDisplayName(engine: string | null | undefined): string {
  if (engine === 'anthropic') return 'Claude Opus';
  if (engine === 'gemini') return 'Gemini';
  return 'Design Factory';
}

/**
 * Expandable AI Design Engine & sealed credential manager embedded inside Landing Page Studio.
 * Uses distinct accessible labels so it never collides with BidModel when rendered on `/bids`.
 */
export function StudioModelPanel({ initialStatus, onStatusChange }: StudioModelPanelProps) {
  const [status, setStatus] = useState<StudioModelStatus>(
    initialStatus ?? { saved: false, provider: null, source: null },
  );
  const [provider, setProvider] = useState<LlmProviderId>(initialStatus?.provider ?? 'anthropic');
  const [token, setToken] = useState('');
  const [configOpen, setConfigOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!initialStatus) return;
    setStatus(initialStatus);
    if (initialStatus.provider === 'anthropic' || initialStatus.provider === 'gemini') {
      setProvider(initialStatus.provider);
    }
  }, [initialStatus]);

  useEffect(() => {
    if (initialStatus !== undefined) return;
    let live = true;
    void api<StudioModelStatus>('/api/landing-pages/studio/model-key').then(
      (body) => {
        if (!live) return;
        setStatus(body);
        if (body.provider === 'anthropic' || body.provider === 'gemini') {
          setProvider(body.provider);
        }
        onStatusChange?.(body);
      },
      () => {
        // Degrade gracefully to deterministic mode when endpoint is absent.
      },
    );
    return () => {
      live = false;
    };
  }, [initialStatus, onStatusChange]);

  async function submitCredentials(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError('');
    setNotice('');
    try {
      const next = await api<StudioModelStatus>('/api/landing-pages/studio/model-key', {
        method: 'PUT',
        body: { provider, key: token.trim() },
      });
      setStatus(next);
      setToken('');
      if (next.provider === 'anthropic' || next.provider === 'gemini') {
        setProvider(next.provider);
      }
      onStatusChange?.(next);
      setNotice(
        next.saved && next.source === 'landing'
          ? 'Studio AI credentials sealed on the server.'
          : 'Studio token cleared.',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update studio credentials.');
    } finally {
      setPending(false);
    }
  }

  async function clearCredentials() {
    if (pending) return;
    setPending(true);
    setError('');
    setNotice('');
    try {
      const next = await api<StudioModelStatus>('/api/landing-pages/studio/model-key', {
        method: 'PUT',
        body: { provider, key: '' },
      });
      setStatus(next);
      setToken('');
      onStatusChange?.(next);
      setNotice(
        next.saved && next.source === 'bid'
          ? 'Studio override cleared. Falling back to Bid Pipeline credentials.'
          : 'Studio credentials cleared. Running in deterministic mode.',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not clear studio credentials.');
    } finally {
      setPending(false);
    }
  }

  const activeProviderMeta =
    STUDIO_PROVIDERS.find((item) => item.id === provider) ?? STUDIO_PROVIDERS[0]!;
  const statusText = studioModelStatusLabel(status);
  const connected = status.saved && status.provider !== null;

  return (
    <div
      data-testid="studio-model-panel"
      className="studio-panel gap-4"
      aria-label="AI design engine settings"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <span
            className={
              connected
                ? 'inline-flex items-center gap-1.5 rounded-full bg-success-soft px-3 py-1 text-xs font-semibold text-success-text'
                : 'inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-xs font-semibold text-muted-foreground'
            }
          >
            {connected ? (
              <CheckCircle2 size={13} aria-hidden="true" />
            ) : (
              <Cpu size={13} aria-hidden="true" />
            )}
            <span>{statusText}</span>
          </span>
          {status.saved && status.source === 'bid' && status.provider ? (
            <span className="text-xs text-muted-foreground">
              {status.provider === 'anthropic' ? 'Anthropic (Claude Opus)' : 'Google Gemini'}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-expanded={configOpen}
            aria-controls="studio-model-config-drawer"
            onClick={() => setConfigOpen((prev) => !prev)}
          >
            <KeyRound size={14} aria-hidden="true" />
            <span>AI engine &amp; credentials</span>
            {configOpen ? (
              <ChevronUp size={14} aria-hidden="true" />
            ) : (
              <ChevronDown size={14} aria-hidden="true" />
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={skillsOpen}
            aria-controls="studio-skills-stack-drawer"
            onClick={() => setSkillsOpen((prev) => !prev)}
          >
            <Layers size={14} aria-hidden="true" />
            <span>Active Design Skills &amp; Stack</span>
            {skillsOpen ? (
              <ChevronUp size={14} aria-hidden="true" />
            ) : (
              <ChevronDown size={14} aria-hidden="true" />
            )}
          </Button>
        </div>
      </div>

      {configOpen ? (
        <form
          id="studio-model-config-drawer"
          className="grid gap-4 border-t border-border pt-4"
          onSubmit={(event) => void submitCredentials(event)}
        >
          <p className="text-sm leading-relaxed text-muted-foreground">
            Connect Anthropic (Claude Opus) or Google Gemini to elevate editorial copy and run
            multi-pass critique. Credentials are sealed server-side and never returned to the
            browser. Leave empty to stay in deterministic design mode.
          </p>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <Label htmlFor="studio-ai-engine">AI design engine</Label>
              <select
                id="studio-ai-engine"
                className={selectClass}
                value={provider}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === 'anthropic' || value === 'gemini') setProvider(value);
                }}
              >
                {STUDIO_PROVIDERS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-xs text-muted-foreground">{activeProviderMeta.modelNote}</p>
            </div>

            <div className="min-w-0">
              <Label htmlFor="studio-ai-token">Engine API token</Label>
              <Input
                id="studio-ai-token"
                type="password"
                autoComplete="off"
                placeholder={activeProviderMeta.placeholder}
                value={token}
                onChange={(event) => setToken(event.target.value)}
                className="h-11 text-sm"
              />
              <p className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                <ShieldCheck size={13} aria-hidden="true" />
                <span>Encrypted at rest. Saving empty clears the studio token.</span>
              </p>
            </div>
          </div>

          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="text-sm text-success-text">
              {notice}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2.5">
            <Button type="submit" size="sm" loading={pending}>
              <Sparkles size={14} aria-hidden="true" />
              <span>Save studio credentials</span>
            </Button>
            {status.saved && status.source === 'landing' ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={pending}
                onClick={() => void clearCredentials()}
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>Clear studio token</span>
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}

      {skillsOpen ? (
        <div
          id="studio-skills-stack-drawer"
          className="grid gap-4 border-t border-border pt-4"
          aria-label="Active Design Skills and Stack"
        >
          <div className="grid gap-2">
            <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              Active Design Skills
            </p>
            <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2">
              {ACTIVE_DESIGN_SKILLS.map((skill) => (
                <li
                  key={skill.name}
                  className="grid gap-1 rounded-xl border border-border bg-background px-3.5 py-2.5"
                >
                  <span className="font-mono text-xs font-semibold text-heading">{skill.name}</span>
                  <span className="text-xs leading-relaxed text-muted-foreground">
                    {skill.scope}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="grid gap-2">
            <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              Installed Production Stack
            </p>
            <ul className="studio-source-list">
              {INSTALLED_STACK.map((tool) => (
                <li key={tool} className="studio-source-chip">
                  <span className="font-mono text-xs font-semibold">{tool}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  );
}
