import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('narrow room', () => {
  it('hides the centered play control below the small breakpoint and shows who is watching', () => {
    const player = readFileSync('src/components/player/VisionPlayer.tsx', 'utf8');
    const button = player.slice(player.indexOf('size-20'), player.indexOf('size-20') + 500);
    expect(button).toContain('max-sm:hidden');
    const room = readFileSync('src/routes/viewer/ScreeningRoom.tsx', 'utf8');
    const watching = room.match(/<p className="([^"]*)">\s*<span aria-hidden/);
    expect(watching?.[1] ?? '').not.toMatch(/\bhidden\b/);
  });
});
