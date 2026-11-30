# One density, and an Instance colour from the Instance name

**Density.** There is one density and no toggle: 14px body text, 13px in dense lists, 12–13px monospace, a 4px spacing grid and 32px rows. Below 1200px the Nav becomes a 56px icon rail that keeps the Instance band and the Inbox count. Below about 1100px the Detail panel overlays (ADR 0013). The minimum supported width is 720px, with no horizontal page scroll.

**Instance identity.** Several Instances often run side by side as PWAs, and today they look identical apart from the window title. Each Instance gets a hue chosen by hashing its name into a fixed set of about 8 hues, kept clear of the status hues (ADR 0015). The hue colours:

- a thin band at the top of the Nav;
- a square with the name's initial, then the name in large type, as the first Nav item (the square alone in the rail);
- the PWA's `theme-color` meta, set at runtime, so the OS window chrome matches.

With no Instance name set, all three are neutral. Notification titles already carry the Instance name and stay as they are.

## Considered Options

- **A density toggle (comfortable/compact)**: rejected; it doubles every screen's layout and flow test for little gain on a tool used at a desk.
- **A user-picked Instance colour**: rejected under the feature freeze (ADR 0009); it needs a new setting. Hashing the existing name needs no API or domain change.
- **Name only, no colour**: rejected; a name is not readable at a glance from a window strip or the Dock.
