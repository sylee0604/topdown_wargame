export class Input {
  private readonly down = new Set<string>();
  private readonly pressed = new Set<string>();
  mouseX = 0;
  mouseY = 0;
  mouseDown = false;
  mousePressed = false;
  rightPressed = false;
  hasMouse = false;
  private readonly listeners: Array<[EventTarget, string, EventListener]> = [];

  constructor(private readonly target: HTMLElement) {
    this.on(window, 'keydown', (e) => {
      const k = (e as KeyboardEvent).code;
      if (['Space', 'Tab', 'ControlLeft'].includes(k)) e.preventDefault();
      if (!this.down.has(k)) this.pressed.add(k);
      this.down.add(k);
    });
    this.on(window, 'keyup', (e) => this.down.delete((e as KeyboardEvent).code));
    this.on(window, 'blur', () => {
      this.down.clear();
      this.mouseDown = false;
    });
    this.on(window, 'mousemove', (e) => {
      const m = e as MouseEvent;
      this.mouseX = m.clientX;
      this.mouseY = m.clientY;
      this.hasMouse = true;
    });
    this.on(target, 'mousedown', (e) => {
      const m = e as MouseEvent;
      if (m.button === 0) {
        this.mouseDown = true;
        this.mousePressed = true;
      } else if (m.button === 2) {
        this.rightPressed = true;
      }
    });
    this.on(window, 'mouseup', (e) => {
      if ((e as MouseEvent).button === 0) this.mouseDown = false;
    });
    this.on(target, 'contextmenu', (e) => e.preventDefault());
  }

  private on(t: EventTarget, type: string, fn: EventListener): void {
    t.addEventListener(type, fn);
    this.listeners.push([t, type, fn]);
  }

  isDown(code: string): boolean {
    return this.down.has(code);
  }

  wasPressed(code: string): boolean {
    return this.pressed.has(code);
  }

  /** call at end of each frame */
  endFrame(): void {
    this.pressed.clear();
    this.mousePressed = false;
    this.rightPressed = false;
  }

  dispose(): void {
    for (const [t, type, fn] of this.listeners) t.removeEventListener(type, fn);
    void this.target;
  }
}
