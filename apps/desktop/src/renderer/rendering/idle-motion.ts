import type { SourceMotionOption } from './adaptive-renderer-host';

/** Count visible idle time and choose a different short, portable gesture. */
export class IdleMotion {
  private remaining = 0;
  private previous: string | undefined;

  constructor(private readonly random = Math.random) { this.reset(); }

  reset(): void {
    this.remaining = 45 + 30 * this.random();
  }

  tick(seconds: number, options: readonly SourceMotionOption[]): string | undefined {
    this.remaining -= seconds;
    if (this.remaining > 0) return undefined;
    this.reset();
    const eligible = options.filter(option => option.category === 'universal' && option.id !== 'gesture.walk');
    const other = eligible.filter(option => option.id !== this.previous);
    const choices = other.length ? other : eligible;
    const result = choices[Math.floor(this.random() * choices.length)]?.id;
    this.previous = result;
    return result;
  }
}
