import { api } from "@/plugins/api";
import type { Player } from "@/plugins/api/interfaces";
import PlayerTimeline from "@/layouts/default/PlayerOSD/PlayerTimeline.vue";
import DashboardNowPlayingView from "@/views/DashboardNowPlayingView.vue";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ref, toValue, type MaybeRefOrGetter } from "vue";
import type { VinylSnapshot } from "@/helpers/vinylNowPlaying";

const vinyl = ref<VinylSnapshot | null>(null);
vi.mock("@/composables/useVinylNowPlaying", () => ({
  useVinylNowPlaying: () => ({ vinyl }),
}));

const { authMock, routeMock, routerMock, storeMock } = vi.hoisted(() => ({
  authMock: {
    isDashboardViewer: (): boolean => false,
    hasScope: (): boolean => false,
  },
  routeMock: { query: {} as Record<string, string> },
  routerMock: {
    currentRoute: { value: { query: {} as Record<string, string> } },
    options: { history: { state: { back: "/discover" as string | null } } },
    back: vi.fn(),
    push: vi.fn(),
  },
  storeMock: {
    frameless: false,
    showFullscreenPlayer: false,
    activePlayerId: undefined as string | undefined,
    enabledPlugins: new Set<string>(),
    currentUser: null as { preferences: Record<string, unknown> } | null,
    activePlayer: undefined as
      | {
          icon?: string | null;
          name: string;
          powered?: boolean;
          current_media?: {
            title?: string;
            artist?: string;
            image_url?: string;
          };
        }
      | undefined,
  },
}));

vi.mock("@/plugins/api", async () => {
  const { ref } = await import("vue");
  // what a dashboard viewer's visualizer preference sync reads
  const api = {
    baseUrl: "",
    players: {} as Record<string, Player>,
    isRemoteConnection: ref(false),
    sendCommand: vi.fn(async () => ({})),
    state: ref("authenticated"),
    subscribe: vi.fn(() => () => {}),
  };
  return {
    api,
    ConnectionState: {
      AUTHENTICATED: "authenticated",
      INITIALIZED: "initialized",
    },
    default: api,
  };
});

vi.mock("@/plugins/store", () => ({
  store: storeMock,
}));

const themeIsDark = vi.hoisted(() => ({ value: true }));
vi.mock("@/composables/useThemePreference", () => ({ isDark: themeIsDark }));

// happy-dom has no WebGL2, so only the enabled plugin decides here
vi.mock("@/plugins/visualizer-relay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/plugins/visualizer-relay")>()),
  visualizerCanRender: () => true,
}));

// what the view asks the shared waveform for
const waveformOptions = vi.hoisted(() => ({
  show: undefined as MaybeRefOrGetter<boolean> | undefined,
}));
vi.mock("@/composables/useActiveTrackWaveform", async () => {
  const { ref } = await import("vue");
  return {
    useActiveTrackWaveform: (options?: {
      show?: MaybeRefOrGetter<boolean>;
    }) => {
      waveformOptions.show = options?.show;
      return { waveformBins: ref(null) };
    },
  };
});

vi.mock("vue-router", () => ({
  useRoute: () => routeMock,
}));

// Pulled in transitively via @/helpers/utils; mocked so their module-load side effects (AuthManager reading localStorage) don't leak into this test.
vi.mock("@/plugins/router", () => ({
  default: routerMock,
}));
vi.mock("@/plugins/auth", () => ({
  authManager: authMock,
  default: {},
}));

vi.mock("@/plugins/i18n", () => ({
  $t: (key: string) => key,
}));

vi.mock("@/helpers/players", async (importOriginal) => ({
  getPlayerDisplayName: (player: { name: string }) => player.name,
  resolvePlayer: (await importOriginal<typeof import("@/helpers/players")>())
    .resolvePlayer,
}));

vi.mock("@vueuse/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vueuse/core")>()),
  useColorMode: () => ({ value: "light" }),
  useDocumentVisibility: () => ({ value: "visible" }),
}));

function listedPlayer(playerId: string, legacyIds: string[] = []): Player {
  return { player_id: playerId, legacy_ids: legacyIds } as unknown as Player;
}

// PlayerTimeline stub avoids pulling in transport/waveform machinery; MarqueeText needs a slot passthrough so title/artist text stays assertable.
function mountView() {
  return mount(DashboardNowPlayingView, {
    global: {
      stubs: {
        PlayerTimeline: true,
        VisualizerCanvas: true,
        MarqueeText: { template: "<span><slot /></span>" },
      },
    },
  });
}

describe("DashboardNowPlayingView", () => {
  // a view left mounted would still answer the next test's Escape
  enableAutoUnmount(afterEach);

  beforeEach(() => {
    vinyl.value = null;
    authMock.isDashboardViewer = () => false;
    routeMock.query = {};
    routerMock.options.history.state.back = "/discover";
    routerMock.back.mockClear();
    routerMock.push.mockClear();
    storeMock.frameless = false;
    storeMock.showFullscreenPlayer = false;
    storeMock.activePlayerId = undefined;
    storeMock.activePlayer = undefined;
    storeMock.currentUser = null;
    api.players = {};
  });

  it("pins the active player from the player query param on mount", () => {
    routeMock.query = { player: "player-1" };
    mountView();
    expect(storeMock.activePlayerId).toBe("player-1");
  });

  it("pins the player an old id in the player query param was merged into", () => {
    api.players = { kitchen: listedPlayer("kitchen", ["absorbed"]) };
    routeMock.query = { player: "absorbed" };
    mountView();
    expect(storeMock.activePlayerId).toBe("kitchen");
  });

  // the first viewer test of the file: it starts the preference sync, which
  // reads this query only once as the mocked route is not reactive
  it("shows the waveform as the casting user chose for Now Playing", async () => {
    authMock.isDashboardViewer = () => true;
    routerMock.currentRoute.value.query = {
      dashboard_id: "cast_1",
      viewer_key: "key",
    };
    vi.mocked(api.sendCommand).mockResolvedValue({
      "dashboard.now_playing.show_waveform": false,
    });
    try {
      mountView();
      await flushPromises();
      expect(toValue(waveformOptions.show)).toBe(false);
    } finally {
      routerMock.currentRoute.value.query = {};
      vi.mocked(api.sendCommand).mockResolvedValue({});
    }
  });

  it("shows the waveform until a choice is made", () => {
    mountView();
    expect(toValue(waveformOptions.show)).toBe(true);
  });

  it("shows the waveform again once the choice is reset", () => {
    storeMock.currentUser = {
      preferences: { "dashboard.now_playing.show_waveform": null },
    };
    try {
      mountView();
      expect(toValue(waveformOptions.show)).toBe(true);
    } finally {
      storeMock.currentUser = null;
    }
  });

  it("shows a fallback message when no player is active", () => {
    const wrapper = mountView();
    expect(wrapper.text()).toContain("no_player");
  });

  it("renders the current track's title and artist with artwork", () => {
    storeMock.activePlayer = {
      name: "Kitchen",
      powered: true,
      current_media: {
        title: "Song Title",
        artist: "Artist Name",
        image_url: "http://example.com/art.jpg",
      },
    };
    const wrapper = mountView();

    expect(wrapper.text()).toContain("Song Title");
    expect(wrapper.text()).toContain("Artist Name");
    expect(wrapper.get("img").attributes("src")).toBe(
      "http://example.com/art.jpg",
    );
    expect(wrapper.find(".artwork-backdrop").exists()).toBe(true);
  });

  it("keeps the original background when the user disables artwork backgrounds", () => {
    storeMock.currentUser = { preferences: { artwork_background: false } };
    storeMock.activePlayer = {
      name: "Kitchen",
      powered: true,
      current_media: { image_url: "http://example.com/art.jpg" },
    };
    const wrapper = mountView();
    expect(wrapper.find(".artwork-backdrop").exists()).toBe(false);
    expect(wrapper.find(".now-playing-artwork-image").exists()).toBe(true);
    wrapper.unmount();
  });

  it("shows the player name instead of track info when powered off", () => {
    storeMock.activePlayer = {
      name: "Kitchen",
      powered: false,
      current_media: { title: "Song Title" },
    };
    const wrapper = mountView();

    expect(wrapper.text()).toContain("Kitchen");
    expect(wrapper.text()).not.toContain("Song Title");
  });

  it("replaces Phono In with recognized Vinyl without a fake seek timeline", async () => {
    storeMock.activePlayer = {
      name: "Record Room",
      powered: true,
      current_media: { title: "Phono In" },
    };
    vinyl.value = {
      player_id: "record-room",
      state: "playing",
      source_type: "vinyl",
      title: "Bobby",
      artist: "Phoebe Bridgers",
      album: "Lost Weekend",
      artwork_url: "https://example.com/cover.jpg",
    };
    const wrapper = mountView();
    expect(wrapper.text()).toContain("Bobby");
    expect(wrapper.text()).toContain("Lost Weekend");
    expect(wrapper.text()).not.toContain("Phono In");
    expect(wrapper.find(".disc-motion").exists()).toBe(true);
    expect(wrapper.get(".artwork-backdrop img").attributes("src")).toBe(
      vinyl.value.artwork_url,
    );
    expect(wrapper.find(".now-playing-timeline").exists()).toBe(false);
    vinyl.value = null;
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".disc-motion").exists()).toBe(false);
    expect(wrapper.find(".artwork-backdrop").exists()).toBe(false);
    expect(wrapper.text()).toContain("Phono In");
    expect(wrapper.find(".now-playing-timeline").exists()).toBe(true);
    wrapper.unmount();
  });

  it("follows the app's theme over the device's", () => {
    // the app starts dark, the mocked useColorMode reads the device as light
    storeMock.activePlayer = { name: "Kitchen" };
    const wrapper = mountView();

    expect(wrapper.getComponent(PlayerTimeline).props("color")).toBe("#ffffff");
  });

  describe("in the light theme", () => {
    beforeEach(() => {
      themeIsDark.value = false;
    });
    afterEach(() => {
      themeIsDark.value = true;
      storeMock.enabledPlugins.clear();
      storeMock.currentUser = null;
    });

    it("shows dark text", () => {
      expect(textColor()).toBe("#000000");
    });

    it("keeps text and the timeline readable over the artwork backdrop", () => {
      storeMock.activePlayer = {
        name: "Kitchen",
        powered: true,
        current_media: { image_url: "https://example.com/art.jpg" },
      };

      const wrapper = mountView();
      expect(
        wrapper.get<HTMLElement>(".now-playing-view").element.style.color,
      ).toBe("#ffffff");
      expect(wrapper.getComponent(PlayerTimeline).props("color")).toBe(
        "#ffffff",
      );
    });

    it.each([
      ["dark", "faint", 50, "#000000"],
      ["light", "dominant", 55, "#ffffff"],
    ])("shows %s text over a %s visualizer", (_text, _kind, opacity, color) => {
      storeMock.enabledPlugins.add("milkdrop_visualizer");
      storeMock.currentUser = {
        preferences: { visualizer_enabled: true, visualizer_opacity: opacity },
      };

      expect(textColor()).toBe(color);
    });
  });

  describe("opened from the player on this device", () => {
    it("hides the app's chrome and leaves on a click, back to the player", async () => {
      const wrapper = mountView();
      expect(storeMock.frameless).toBe(true);

      await wrapper.get(".now-playing-view").trigger("click");
      expect(routerMock.back).toHaveBeenCalledTimes(1);

      wrapper.unmount();
      expect(storeMock.frameless).toBe(false);
      expect(storeMock.showFullscreenPlayer).toBe(true);
    });

    it("leaves on Escape", () => {
      mountView();

      escape();

      expect(routerMock.back).toHaveBeenCalledTimes(1);
    });

    it("leaves a dialog, menu or popover open above it to handle Escape first", () => {
      mountView();
      document.body.innerHTML += '<div role="dialog"></div>';

      escape();

      expect(routerMock.back).not.toHaveBeenCalled();
      document.querySelector('[role="dialog"]')?.remove();
    });

    it("shows a labelled close control that leaves, back to the player", async () => {
      const wrapper = mountView();
      const close = wrapper.get('[aria-label="close"]');

      await close.trigger("click");

      expect(routerMock.back).toHaveBeenCalledTimes(1);
    });

    it("does not reopen the player for an unmount this view did not ask for", () => {
      const wrapper = mountView();

      // e.g. the command center opening another page over this one
      wrapper.unmount();

      expect(storeMock.showFullscreenPlayer).toBe(false);
    });

    it("clears a fullscreen-player flag a browser Forward brings back stale", async () => {
      const first = mountView();
      // leaving sets the flag for the player page this unmount lands on
      await first.get(".now-playing-view").trigger("click");
      first.unmount();
      expect(storeMock.showFullscreenPlayer).toBe(true);

      // Forward reopens this view; nothing here covers it, so the flag from
      // the page just left must not survive into this mount
      mountView();

      expect(storeMock.showFullscreenPlayer).toBe(false);
    });

    it("stays while the timeline is used", async () => {
      storeMock.activePlayer = { name: "Kitchen" };
      const wrapper = mountView();

      await wrapper.get(".now-playing-timeline").trigger("click");

      expect(routerMock.back).not.toHaveBeenCalled();
    });

    it("goes to the start page when there is nothing to go back to", async () => {
      routerMock.options.history.state.back = null;
      const wrapper = mountView();

      await wrapper.get(".now-playing-view").trigger("click");

      expect(routerMock.push).toHaveBeenCalledWith("/");
    });
  });

  it.each([
    ["cast to a display", () => (authMock.isDashboardViewer = () => true)],
    ["opened as a kiosk link", () => (routeMock.query = { frameless: "" })],
  ])("stays as it is when %s", async (_case, setUp) => {
    setUp();
    const wrapper = mountView();

    expect(wrapper.find('[aria-label="close"]').exists()).toBe(false);
    await wrapper.get(".now-playing-view").trigger("click");
    escape();
    wrapper.unmount();

    expect(routerMock.back).not.toHaveBeenCalled();
    expect(storeMock.frameless).toBe(false);
    expect(storeMock.showFullscreenPlayer).toBe(false);
  });
});

function textColor() {
  return mountView().get<HTMLElement>(".now-playing-view").element.style.color;
}

// useEscapeBack listens on window and only acts on an event that actually
// bubbles there, the way a real keypress does.
function escape() {
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
}
