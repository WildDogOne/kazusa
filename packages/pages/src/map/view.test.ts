import { describe, expect, it } from "vitest";
import {
  computeMapGeometry,
  type MapGeometry,
  type MapNode,
  type Point,
} from "./layout";
import {
  curveBetween,
  pointOnCurve,
  computeRegions,
  computeReveal,
  edgesAt,
  markerFor,
  planLabels,
  revealAt,
  REVEAL_STEP,
  roadPath,
  type Bounds,
} from "./view";
import { buildPlaceIndex, type MapPlace } from "./places";

function place(
  id: string,
  parent?: string,
  connections: Record<string, number> = {},
): MapPlace {
  return {
    id,
    name: id,
    ...(parent ? { parent } : {}),
    summary: "",
    entryMinutes: 2,
    connections: Object.entries(connections).map(([to, minutes]) => ({
      to,
      ways: [{ by: "walk", minutes }],
    })),
  };
}

const geometry = computeMapGeometry(
  buildPlaceIndex([
    place("town", undefined, { port: 30 }),
    place("square", "town", { market: 1, dock: 9 }),
    place("market", "town", { dock: 20 }),
    place("port"),
    place("dock", "port"),
    place("ferry", "port"),
  ]),
  {},
);
const reveal = computeReveal(geometry);

describe("reveal", () => {
  it("shows an area's inside only after the area itself", () => {
    expect(reveal.get("town")).toBe(0);
    expect(reveal.get("square")).toBeGreaterThan(0);
  });

  it("stands a hidden place in for its area", () => {
    expect(markerFor(geometry, reveal, "square", 0.001)).toBe("town");
    expect(markerFor(geometry, reveal, "square", 5)).toBe("square");
  });
});

describe("revealAt", () => {
  const shownAt = (zoom: number, options = {}) => {
    const at = revealAt(geometry, { zoom, ...options });
    return new Set([...geometry.nodes.keys()].filter((id) => at.get(id) === 0));
  };

  it("always shows the top of the map, and an area's inside once it has room", () => {
    expect(shownAt(0.0001)).toEqual(new Set(["town", "port"]));
    expect(shownAt(5)).toEqual(new Set(geometry.nodes.keys()));
  });

  it("opens an area as soon as one place inside it fits", () => {
    const opened = [0.02, 0.05, 0.1, 0.2, 0.5, 1].map((zoom) => {
      const at = revealAt(geometry, { zoom });
      return at.get("open:town") === 0;
    });
    expect(opened).toContain(true);
    expect(opened[0]).toBe(false);
  });

  it("lets the busiest place in first when only one fits", () => {
    const first = [0.02, 0.05, 0.1, 0.2, 0.5]
      .map((zoom) =>
        shownAt(zoom, { weight: (id: string) => (id === "market" ? 9 : 0) }),
      )
      .find((busy) => busy.has("square") || busy.has("market"));
    expect(first?.has("market")).toBe(true);
  });

  it("keeps a place out when its whole name has no room", () => {
    const tight = shownAt(1, { nameWidth: () => 10_000 });
    expect(tight.has("square") && tight.has("market")).toBe(false);
  });

  it("keeps a place out until its count has room, when counts show", () => {
    const weight = () => 3;
    const count = (options: object) =>
      [0.02, 0.03, 0.05, 0.07, 0.1, 0.15, 0.2, 0.3, 0.5].reduce(
        (total, zoom) => total + shownAt(zoom, { weight, ...options }).size,
        0,
      );
    expect(count({ counted: true })).toBeLessThan(count({}));
    expect(shownAt(5, { weight, counted: true })).toEqual(
      new Set(geometry.nodes.keys()),
    );
  });

  it("never takes back a place as you zoom in", () => {
    // "quiet" shows once the west opens; later the east opens and its busier
    // "busy" would claim the same spot, before both fit further in.
    const node = (
      id: string,
      x: number,
      radius: number,
      parent?: string,
    ): MapNode => ({
      id,
      x,
      y: 0,
      radius,
      isArea: radius > 100,
      depth: parent ? (parent === "city" ? 1 : 2) : 0,
      ...(parent ? { parent } : {}),
    });
    const nodes = [
      node("city", -9000, 3000),
      node("west", -2000, 600, "city"),
      node("east", 2000, 200, "city"),
      node("quiet", 0, 40, "west"),
      node("busy", 50, 40, "east"),
    ];
    const crowded: MapGeometry = {
      nodes: new Map(nodes.map((n) => [n.id, n])),
      order: nodes.map((n) => n.id),
      coordinates: {},
      edges: [],
    };
    const weight = (id: string) => (id === "busy" ? 9 : 0);
    const shown = (zoom: number) =>
      revealAt(crowded, { zoom, weight }).get("quiet") === 0;
    const steps = Array.from({ length: 30 }, (_, k) => REVEAL_STEP ** (k - 20));
    const first = steps.findIndex(shown);
    expect(first).toBeGreaterThan(-1);
    for (const zoom of steps.slice(first))
      expect(shown(zoom), `at ${zoom}`).toBe(true);
  });

  it("shows a pinned place and the areas around it, whatever the room", () => {
    expect(shownAt(0.0001, { pinned: ["dock"] })).toEqual(
      new Set(["town", "port", "dock"]),
    );
  });
});

describe("planLabels", () => {
  const plan = (
    zoom: number,
    people: Record<string, number> = {},
    namesFirst = false,
  ) =>
    planLabels({
      geometry,
      regions: computeRegions(geometry),
      reveal,
      edges: edgesAt(geometry, reveal, zoom),
      zoom,
      nameOf: (id) => id,
      peopleAt: (id) => people[id] ?? 0,
      maxAvatars: 4,
      namesFirst,
    });

  it("names areas first when zoomed out, and never on top of each other", () => {
    const far = plan(0.2);
    expect([...far.areaNames.keys()].sort()).toEqual(["port", "town"]);
    const heights = [...plan(0.001).areaNames.values()]
      .map(({ y, dy }) => y * 0.001 + dy)
      .sort((a, b) => a - b);
    heights.slice(1).forEach((height, i) => {
      expect(height - heights[i]).toBeGreaterThan(14);
    });
  });

  it("writes everything once there's room", () => {
    const near = plan(5);
    expect(near.names).toEqual(new Set(["square", "market", "dock", "ferry"]));
    expect(near.times.size).toBeGreaterThan(0);
  });

  it("reduces a crowd that won't fit to a count", () => {
    const crowded = plan(0.01, { town: 30, port: 2 });
    expect(crowded.avatars.get("town")).toBeLessThanOrEqual(4);
    expect(crowded.avatars.has("port")).toBe(true);
  });

  it("names areas before faces, when asked, and never counts over a place", () => {
    const people = { town: 30, port: 30 };
    const zooms = Array.from({ length: 60 }, (_, i) => 0.002 * (i + 1));
    const plans = zooms.map((zoom) => ({
      faces: plan(zoom, people),
      names: plan(zoom, people, true),
    }));
    for (const { faces, names } of plans)
      expect(names.areaNames.size).toBeGreaterThanOrEqual(faces.areaNames.size);
    expect(plans.every(({ faces }) => faces.avatars.size === 2)).toBe(true);
    expect(plans[0].names.avatars.size).toBeLessThan(2);
    expect(plans.at(-1)!.names.avatars.size).toBe(2);
  });

  describe("in a crowded corner", () => {
    const node = (id: string, x: number, y = 0): MapNode => ({
      id,
      x,
      y,
      radius: 200,
      isArea: true,
      depth: 0,
    });
    const place = (
      nodes: readonly MapNode[],
      names: Record<string, string>,
      people: Record<string, number> = {},
      frame?: Bounds,
    ) => {
      const map: MapGeometry = {
        nodes: new Map(nodes.map((n) => [n.id, n])),
        order: nodes.map((n) => n.id),
        coordinates: {},
        edges: [],
      };
      return planLabels({
        geometry: map,
        regions: computeRegions(map),
        reveal: new Map(),
        edges: [],
        zoom: 0.1,
        nameOf: (id) => names[id] ?? id,
        peopleAt: (id) => people[id] ?? 0,
        maxAvatars: 4,
        namesFirst: true,
        canvasWidth: 2000,
        frame,
      });
    };

    it("puts a name beside its area when others are above and below", () => {
      const spot = place(
        [node("mid", 0), node("up", 0, -300), node("down", 0, 300)],
        {},
      ).areaNames.get("mid")!;
      expect(spot.dy).toBe(0);
      expect(Math.abs(spot.dx)).toBeGreaterThan(0);
    });

    it("never sets a name nearer another place than its own", () => {
      const nodes = [0, 300, 600, 900].flatMap((x) =>
        [0, 400, 800].map((y) => node(`Harbor ${x} ${y}`, x + y / 4, y)),
      );
      const people = Object.fromEntries(nodes.map(({ id }) => [id, 3]));
      const { areaNames } = place(nodes, {}, people);
      expect(areaNames.size).toBeGreaterThan(0);
      for (const [id, spot] of areaNames) {
        const own = nodes.find((n) => n.id === id)!;
        // On its area's own edge, the outline says whose it is.
        if (spot.x !== own.x || spot.y !== own.y) continue;
        const letters = Math.max(...spot.lines.map((line) => line.length));
        const half = ((letters * 6.1 + 4) * 1.15) / 2;
        const tall = 7.5 * spot.lines.length;
        const gap = (x: number, y: number) =>
          Math.hypot(
            Math.max(0, Math.abs(x * 0.1 - own.x * 0.1 - spot.dx) - half),
            Math.max(0, Math.abs(y * 0.1 - own.y * 0.1 - spot.dy) - tall),
          );
        const mine = Math.min(gap(own.x, own.y), gap(own.x, own.y + 460));
        const others = nodes.filter((other) => other !== own);
        expect(
          Math.min(...others.map(({ x, y }) => gap(x, y))),
        ).toBeGreaterThan(mine);
      }
    });

    it("counts people without a name, but not inside another area", () => {
      const around = [-250, 250].flatMap((x) =>
        [-900, -600, -300, 0, 300, 600, 900].map((y) =>
          node(`${x},${y}`, x, y),
        ),
      );
      const mid = node("The Integrated Arts District of Old Harbor", 0);
      const people = { [mid.id]: 9 };
      const outer = place([...around, mid], {}, people);
      expect(outer.areaNames.has(mid.id)).toBe(false);
      expect(outer.avatars.get(mid.id)).toBe(0);
      const inner = place(
        [...around, { ...mid, parent: "250,0", depth: 1 }],
        {},
        people,
      );
      expect(inner.areaNames.has(mid.id)).toBe(false);
      expect(inner.avatars.has(mid.id)).toBe(false);
    });

    const inside = [-600, 600].map((y) => ({
      ...node(`in ${y}`, 0, y),
      radius: 40,
      isArea: false,
      depth: 1,
      parent: "mid",
    }));

    it("never sets a name on an area's edge right by another marker", () => {
      const spotWith = (y: number) =>
        place(
          [{ ...node("mid", 0), radius: 700 }, ...inside, node("near", 0, y)],
          {},
        ).areaNames.get("mid");
      const alone = spotWith(9000)!;
      expect(alone.y).toBeLessThan(-600);
      expect(spotWith(alone.y + 220)).not.toEqual(alone);
      expect(spotWith(alone.y - 220)).not.toEqual(alone);
    });

    it("moves a name on an area's edge over from a marker beside it", () => {
      const spotWith = (x: number, y: number) =>
        place(
          [
            { ...node("mid", 0), radius: 700 },
            ...inside,
            { ...node("near", x, y), radius: 40, isArea: false },
          ],
          { mid: "Old Harbor" },
          {},
        ).areaNames.get("mid")!;
      const alone = spotWith(9000, 0);
      const half = ("Old Harbor".length * 6.1 * 1.15) / 2;
      const beside = spotWith((half + 12) / 0.1, alone.y);
      expect(alone.dx).toBe(0);
      expect(beside).toEqual({ ...alone, dx: -26 });
    });

    it("never sets a name level with a marker right beside it", () => {
      const half = ("Old Harbor".length * 6.1 * 1.15) / 2;
      const around = [
        node("up", 0, -300),
        node("left", -900),
        node("right", 900),
      ];
      const spotWith = (x: number, y: number) =>
        place(
          [
            { ...node("mid", 0), radius: 40 },
            ...around,
            { ...node("near", x, y), radius: 20, isArea: false },
          ],
          { mid: "Old Harbor" },
          { mid: 9 },
        ).areaNames.get("mid");
      const alone = spotWith(9000, 0)!;
      expect(alone.dy).toBeGreaterThan(30);
      const level = alone.y + alone.dy / 0.1;
      expect(spotWith((half + 20) / 0.1, level)).not.toEqual(alone);
    });

    it("leaves out a name the edge of the screen would cut", () => {
      const spots = [-600, 0, 600].map((y) => node("Old Harbor " + y, 0, y));
      const frame = { left: -200, top: -4000, right: 4000, bottom: 4000 };
      const startsAt = (edge?: Bounds) =>
        [...place(spots, {}, {}, edge).areaNames.values()].map(
          ({ x, dx, lines }) =>
            x * 0.1 +
            dx -
            (Math.max(...lines.map(({ length }) => length)) * 6.1 * 1.15) / 2,
        );
      expect(Math.min(...startsAt())).toBeLessThan(frame.left * 0.1);
      expect(startsAt(frame).filter((start) => start < -20)).toEqual([]);
    });

    it("names a place that has no room for its count too", () => {
      const around = [
        node("up", 0, -300),
        node("down", 0, 450),
        node("left", -500),
        node("right", 500),
      ];
      const { areaNames, avatars } = place(
        [node("mid", 0), ...around],
        { mid: "Harbor" },
        { mid: 9 },
      );
      expect(areaNames.has("mid")).toBe(true);
      expect(avatars.has("mid")).toBe(false);
    });

    it("breaks a long name in half when one line has no room", () => {
      const names = { mid: "The Integrated Arts District of Old Harbor" };
      const around = [-1200, 1200].flatMap((x) =>
        [-600, -300, 0, 300, 600].map((y) => node(`${x},${y}`, x, y)),
      );
      expect(
        place([node("mid", 0)], names).areaNames.get("mid")?.lines,
      ).toEqual([names.mid]);
      expect(
        place([node("mid", 0), ...around], names).areaNames.get("mid")?.lines,
      ).toEqual(["The Integrated Arts", "District of Old Harbor"]);
    });
  });
});

describe("travel times", () => {
  const spots = {
    hub: [0, 0],
    north: [0, -4000],
    east: [4000, 0],
    far: [9000, 0],
  };
  const nodes = Object.entries(spots).map(([id, [x, y]]): MapNode => ({
    id,
    x,
    y,
    radius: 40,
    isArea: false,
    depth: 0,
  }));
  const timesOf = (
    roads: readonly (readonly [string, string])[],
    selected: string | null,
    placed: readonly MapNode[] = nodes,
  ) => {
    const map: MapGeometry = {
      nodes: new Map(placed.map((n) => [n.id, n])),
      order: placed.map((n) => n.id),
      coordinates: {},
      edges: roads.map(([a, b]) => ({ a, b, minutes: 5, by: "foot" })),
    };
    const { times } = planLabels({
      geometry: map,
      regions: computeRegions(map),
      reveal: new Map(placed.map((n) => [n.id, 0])),
      edges: edgesAt(map, new Map(placed.map((n) => [n.id, 0])), 0.1),
      zoom: 0.1,
      nameOf: (id) => id,
      peopleAt: () => 0,
      maxAvatars: 4,
      selected,
    });
    return [...times.values()];
  };

  it("times only a selected place's own roads", () => {
    const roads = [
      ["hub", "north"],
      ["hub", "east"],
      ["east", "far"],
    ] as const;
    expect(timesOf(roads, null)).toHaveLength(3);
    expect(timesOf(roads, "hub")).toHaveLength(2);
    expect(timesOf(roads, "far")).toHaveLength(1);
  });

  it("sets them clear of the selected place's other roads", () => {
    const roads = [
      ["hub", "north"],
      ["hub", "east"],
    ] as const;
    let count = 0;
    for (const x of [-1200, -900, -600, -300, 300, 600, 900, 1200]) {
      const placed = nodes.map((n) =>
        n.id === "east" ? { ...n, x, y: -4000 } : n,
      );
      const at = (id: string) => placed.find((n) => n.id === id)!;
      const curves = roads.map(([from, to]) => curveBetween(at(from), at(to)));
      const isOn = (curve: (typeof curves)[number], time: Point) =>
        Array.from({ length: 49 }, (_, i) => pointOnCurve(curve, i / 48)).some(
          (point) =>
            Math.abs(point.x - time.x) < 340 && Math.abs(point.y - time.y) < 70,
        );
      for (const time of timesOf(roads, "hub", placed)) {
        count += 1;
        expect(curves.filter((curve) => isOn(curve, time))).toHaveLength(1);
      }
    }
    expect(count).toBeGreaterThan(0);
  });
});

describe("edgesAt", () => {
  it("merges roads between closed areas and drops those inside them", () => {
    const far = edgesAt(geometry, reveal, 0.001);
    expect(far).toHaveLength(1);
    expect(far[0]).toMatchObject({ exact: false, minutes: 9 });
    expect(new Set([far[0].from, far[0].to])).toEqual(
      new Set(["town", "port"]),
    );
  });

  it("draws every road once zoomed in", () => {
    const near = edgesAt(geometry, reveal, 5);
    expect(near.map((edge) => edge.exact)).toEqual(near.map(() => true));
    expect(near).toHaveLength(geometry.edges.length);
  });
});

describe("computeRegions", () => {
  it("makes one closed region per area, parents first", () => {
    const regions = computeRegions(geometry);
    expect(regions.map((region) => region.id).sort()).toEqual(["port", "town"]);
    for (const region of regions) expect(region.path.endsWith("Z")).toBe(true);
  });
});

describe("roadPath", () => {
  it("draws the same curve from whichever end it starts", () => {
    const a = { id: "a", x: 0, y: 0 };
    const b = { id: "b", x: 100, y: 0 };
    expect(roadPath(a, b)).toMatch(/^M0\.0 0\.0Q.* 100\.0 0\.0$/);
    expect(roadPath(b, a)).toMatch(/^M100\.0 0\.0Q.* 0\.0 0\.0$/);
    const control = (path: string) => path.split("Q")[1].split(" ").slice(0, 2);
    expect(control(roadPath(a, b))).toEqual(control(roadPath(b, a)));
  });
});

describe("island shapes", () => {
  const town = buildPlaceIndex([
    place("town"),
    place("north", "town"),
    place("east", "town"),
    place("west", "town"),
    place("block", "town"),
    place("shop", "block"),
  ]);
  const at = {
    town: { x: 0, y: 0 },
    north: { x: 0, y: -0.02 },
    east: { x: 0.02, y: 0 },
    west: { x: -0.02, y: 0 },
    block: { x: 0, y: 0.02 },
    shop: { x: 0, y: 0.025 },
  };
  const xs = (path: string) =>
    [...path.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) =>
      Number(m[1]),
    );
  /** The drawn outline: each quadratic piece sampled along its curve. */
  const traced = (path: string) => {
    const numbers = [...path.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number);
    const points: { x: number; y: number }[] = [];
    let from = { x: numbers[0], y: numbers[1] };
    for (let i = 2; i + 3 < numbers.length; i += 4) {
      const control = { x: numbers[i], y: numbers[i + 1] };
      const to = { x: numbers[i + 2], y: numbers[i + 3] };
      for (let t = 0; t < 1; t += 0.1)
        points.push({
          x:
            (1 - t) ** 2 * from.x + 2 * (1 - t) * t * control.x + t ** 2 * to.x,
          y:
            (1 - t) ** 2 * from.y + 2 * (1 - t) * t * control.y + t ** 2 * to.y,
        });
      from = to;
    }
    return points;
  };
  /** Whether a point is inside a closed outline (even-odd ray casting). */
  const inside = (
    outline: readonly { x: number; y: number }[],
    { x, y }: { x: number; y: number },
  ) => {
    let hit = false;
    for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
      const a = outline[i];
      const b = outline[j];
      if (
        a.y > y !== b.y > y &&
        x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x
      )
        hit = !hit;
    }
    return hit;
  };
  const island = (moved: typeof at) =>
    computeRegions(computeMapGeometry(town, moved)).find(
      (region) => region.id === "town",
    )!;

  {
    it("stretches only the side a place is dragged out on", () => {
      const before = xs(island(at).path);
      const after = xs(island({ ...at, east: { x: 0.08, y: 0 } }).path);
      // The far side stays where it was; the dragged side reaches out.
      expect(Math.abs(Math.min(...after) - Math.min(...before))).toBeLessThan(
        20,
      );
      expect(Math.max(...after)).toBeGreaterThan(Math.max(...before) + 400);
    });

    it("holds every place inside, and a sub-area's island inside its area's", () => {
      const geometry = computeMapGeometry(town, at);
      const regions = computeRegions(geometry);
      const outer = traced(regions.find((r) => r.id === "town")!.path);
      const inner = traced(regions.find((r) => r.id === "block")!.path);
      for (const id of ["north", "east", "west", "block", "shop"])
        expect(inside(outer, geometry.nodes.get(id)!)).toBe(true);
      for (const point of inner) expect(inside(outer, point)).toBe(true);
    });

    it("tells a point past the island's top from one in it", () => {
      const outer = traced(island(at).path);
      const top = Math.min(...outer.map(({ y }) => y));
      expect(inside(outer, { x: 0, y: top - 10 })).toBe(false);
      expect(inside(outer, { x: 0, y: top + 10 })).toBe(true);
    });
  }
});
