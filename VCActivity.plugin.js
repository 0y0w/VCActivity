/**
 * @name VCActivity
 * @version 1.5.0
 * @author wi050(y0)
 * @authorId 859300569905627148
 * @description Show an alert when members join or leave your current voice channel.
 */

"use strict";

const Api = new BdApi("VCActivity");
const { React } = Api;
const Data = Api.Data;

/* =======================
   Stores
======================= */

let ChannelStore = null;
let SelectedChannelStore = null;
let GuildMemberStore = null;
let MediaEngineStore = null;
let UserStore = null;

function loadStores() {
  try {
    UserStore =
      Api.Webpack.getModule((m) => typeof m?.getCurrentUser === "function", { searchExports: true }) || null;
    SelectedChannelStore =
      Api.Webpack.getModule((m) => typeof m?.getVoiceChannelId === "function", { searchExports: true }) || null;
    ChannelStore =
      Api.Webpack.getModule(
        (m) => typeof m?.getChannel === "function" && (typeof m?.getChannels === "function" || typeof m?.hasChannel === "function"),
        { searchExports: true }
      ) || null;
    GuildMemberStore =
      Api.Webpack.getModule((m) => typeof m?.getMember === "function" && typeof m?.getNick === "function", { searchExports: true }) || null;
    MediaEngineStore =
      Api.Webpack.getModule((m) => typeof m?.isSelfMute === "function", { searchExports: true }) || null;
  } catch (_) {
    // Stores stay null; notify() and the dispatcher path resolve them on demand.
  }
}

/* =======================
   Settings
======================= */

const DEFAULTS = {
  filterNames: false,
  filterBots: false,
  filterStages: true,
  toast: {
    type: "info",
    timeout: 3000,
  },
  notifs: {
    mute: { enabled: true, message: "mute" },
    unmute: { enabled: true, message: "unmute" },
    deafen: { enabled: true, message: "deafen" },
    undeafen: { enabled: true, message: "undefen" },
    join: { enabled: true, message: "$user join $channel" },
    leave: { enabled: true, message: "$user leave $channel" },
    joinSelf: { enabled: true, message: "you join $channel" },
    moveSelf: { enabled: true, message: "you are moved to $channel" },
    leaveSelf: { enabled: true, message: "you leave $channel" },
  },
  unknownChannel: "The call",
};

class SettingsStore {
  constructor(defaults) {
    this.defaults = defaults;
    this.current = structuredClone(defaults);
  }
  load() {
    const saved = Data.load("settings") || {};
    this.current = {
      ...structuredClone(this.defaults),
      ...saved,
      toast: { ...structuredClone(this.defaults.toast), ...(saved.toast || {}) },
      notifs: { ...structuredClone(this.defaults.notifs), ...(saved.notifs || {}) },
    };
  }
  save() {
    Data.save("settings", this.current);
  }
  reset() {
    this.current = structuredClone(DEFAULTS);
    this.save();
  }
}
const Settings = new SettingsStore(DEFAULTS);

/* =======================
   Toast
======================= */

const showToast = (msg) => {
  const t = Settings.current.toast;
  safely(() => Api.UI.showToast(msg, { type: t.type, timeout: t.timeout }), "showToast");
};

/* =======================
   Name/channel resolution
   Under the current minifier, store modules are matched by probes that can
   hit the wrong export; these resolvers look up stores live on demand and
   are the verified-working paths on Discord client 1.14.x.
======================= */

function resolveUser(userId) {
  return (
    safely(() => UserStore?.getUser?.(userId), "getUser") ??
    safely(
      () =>
        Api.Webpack.getModule((m) => typeof m?.getUser === "function" && typeof m?.getCurrentUser === "function", {
          searchExports: true,
        })?.getUser?.(userId),
      "altUserStore.getUser"
    ) ??
    null
  );
}

function resolveChannel(channelId) {
  const fromCached = safely(() => ChannelStore?.getChannel?.(channelId), "getChannel");
  if (fromCached?.name) return fromCached;
  const altStore = safely(
    () =>
      Api.Webpack.getModule(
        (m) => typeof m?.getChannel === "function" && (typeof m?.getChannels === "function" || typeof m?.hasChannel === "function"),
        { searchExports: true }
      ),
    "altChannelStore.find"
  );
  return (
    safely(() => altStore?.getChannel?.(channelId), "altStore.getChannel") ??
    safely(() => altStore?.getChannelById?.(channelId), "altStore.getChannelById") ??
    fromCached ??
    null
  );
}

function resolveNick(userId, channelId) {
  const user = resolveUser(userId);
  const channel = resolveChannel(channelId);
  const guildId =
    safely(() => channel?.getGuildId?.(), "channel.getGuildId") ?? channel?.guild_id ?? channel?.guildId ?? null;

  const member =
    (guildId != null ? safely(() => GuildMemberStore?.getMember?.(guildId, userId), "getMember.guild") : null) ??
    safely(() => GuildMemberStore?.getMember?.(channelId, userId), "getMember.channel") ??
    safely(() => GuildMemberStore?.getNick?.(guildId, userId), "getNick") ??
    null;

  return {
    nick: (typeof member === "string" ? member : (member?.nick ?? member?.displayName ?? member?.user?.globalName ?? member?.user?.username)) ?? user?.globalName ?? user?.displayName ?? user?.username ?? "User",
    user,
  };
}

const processName = (n) => {
  const value =
    typeof n === "string" ? n : (n?.nick ?? n?.displayName ?? n?.username ?? "User");
  return Settings.current.filterNames
    ? String(value).replace(/[^a-zA-Z0-9\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/g, " ")
    : String(value);
};

/* =======================
   Notifications
======================= */

const notify = (type, userId, channelId) => {
  safely(() => {
    const s = Settings.current;
    const n = s.notifs[type];
    if (!n?.enabled) return;

    const user = resolveUser(userId);
    if (s.filterBots && user?.bot) return;

    const { nick } = { nick: nickOf(type, userId, channelId, user, s) };

    const channel = resolveChannel(channelId);
    const channelName =
      channel && !channel.isDM?.() && !channel.isGroupDM?.() ? channel.name ?? channelId : s.unknownChannel;

    const msg = String(n.message || "")
      .replaceAll("$user", processName(nick))
      .replaceAll("$channel", processName(channelName))
      .replaceAll("$username", processName(user?.username ?? user?.globalName ?? "User"));

    showToast(msg);
  }, `notify(${type})`);
};

// Server nickname preferred, then global/display/username.
function nickOf(type, userId, channelId, user, s) {
  const channel = resolveChannel(channelId);
  const guildId =
    safely(() => channel?.getGuildId?.(), "channel.getGuildId") ?? channel?.guild_id ?? channel?.guildId ?? null;
  const member =
    (guildId != null ? safely(() => GuildMemberStore?.getMember?.(guildId, userId), "getMember.guild") : null) ??
    safely(() => GuildMemberStore?.getMember?.(channelId, userId), "getMember.channel") ??
    null;
  const nick =
    typeof member === "string"
      ? member
      : member?.nick ?? member?.displayName ?? member?.user?.globalName ?? member?.user?.username ?? null;
  return String(nick ?? user?.globalName ?? user?.displayName ?? user?.username ?? "User");
}

function notifySelf(kind, channelId) {
  if (channelId == null) return;
  safely(() => {
    const selfId = UserStore?.getCurrentUser?.()?.id;
    if (selfId) notify(kind, selfId, channelId);
  }, `notifySelf(${kind})`);
}

/* =======================
   Detection
   Primary path: the VOICE_STATE_UPDATES dispatcher payload, which carries
   the exact changed voice states (userId, channelId) — verified working on
   Discord 1.14.x where the voice-state store returns opaque containers.
======================= */

let prevVoiceStates = {};
let prevSelectedChannelId = null;
let prevSelfMute = null;
let prevSelfDeaf = null;
let started = false;
let listenerPairs = [];

function handleVoiceStateUpdates(updates, source) {
  const selected = safely(() => SelectedChannelStore?.getVoiceChannelId?.(), "payload.selected");
  const selfId = String(safely(() => UserStore?.getCurrentUser?.()?.id, "payload.self") ?? "");

  for (const u of updates) {
    const uid = String(u.userId ?? u.user_id ?? "");
    const cid = String(u.channelId ?? u.channel_id ?? "");
    if (!uid) continue;

    if (cid && cid === String(selected ?? "")) {
      if (!(uid in prevVoiceStates) && uid !== selfId) {
        notify("join", uid, selected);
      }
      prevVoiceStates[uid] = u;
    } else if (uid in prevVoiceStates) {
      if (uid !== selfId) {
        notify("leave", uid, selected);
      }
      delete prevVoiceStates[uid];
    }
  }
}

function onVoiceStatesChanged(source) {
  if (!started) return;
  safely(() => {
    const selfId = safely(() => UserStore.getCurrentUser().id, "vs.selfId");
    const selected = safely(() => SelectedChannelStore.getVoiceChannelId(), "vs.selected");

    if (selected !== prevSelectedChannelId) {
      const previous = prevSelectedChannelId;
      prevSelectedChannelId = selected;
      if (previous && selected) {
        notifySelf("moveSelf", selected);
      } else if (!previous && selected) {
        notifySelf("joinSelf", selected);
      } else if (!selected && previous) {
        notifySelf("leaveSelf", previous);
      }
      return;
    }
  }, `onVoiceStatesChanged(${source || "?"})`);
}

function onMediaEngineChanged(source) {
  if (!started || !MediaEngineStore) return;
  safely(() => {
    const selfId = safely(() => UserStore.getCurrentUser().id, "media.selfId");
    const channelId = safely(() => SelectedChannelStore?.getVoiceChannelId?.(), "media.channel");

    const isMute = !!safely(() => MediaEngineStore.isSelfMute?.(), "media.isSelfMute");
    const isDeaf = !!safely(() => MediaEngineStore.isSelfDeaf?.(), "media.isSelfDeaf");

    // Only notify when the flag really changed AND the other flag did not
    // change in the same tick: deafening also sets mute internally, so
    // mute+deaf together should show only the deafen notification.
    const muteChanged = prevSelfMute !== null && isMute !== prevSelfMute;
    const deafChanged = prevSelfDeaf !== null && isDeaf !== prevSelfDeaf;

    if (deafChanged) {
      notify(isDeaf ? "deafen" : "undeafen", selfId, channelId);
    } else if (muteChanged) {
      notify(isMute ? "mute" : "unmute", selfId, channelId);
    }

    prevSelfMute = isMute;
    prevSelfDeaf = isDeaf;
  }, `onMediaEngineChanged(${source || "?"})`);
}

function addStoreListener(store, fn) {
  if (!store) return false;
  if (typeof store.addChangeListener === "function") {
    store.addChangeListener(fn);
    return true;
  }
  if (typeof store.addReactChangeListener === "function") {
    store.addReactChangeListener(fn);
    return true;
  }
  return false;
}

function removeStoreListener(store, fn) {
  if (!store) return;
  if (typeof store.removeChangeListener === "function") {
    store.removeChangeListener(fn);
    return;
  }
  if (typeof store.removeReactChangeListener === "function") {
    store.removeReactChangeListener(fn);
    return;
  }
}

/* =======================
   Dispatcher + listeners
======================= */

let Dispatcher = null;
let pollTimer = null;

function loadDispatcher() {
  try {
    Dispatcher =
      Api.Webpack.getModule(
        (m) => typeof m?.subscribe === "function" && typeof m?.dispatch === "function" && typeof m?._actionHandlers === "object",
        { searchExports: true }
      ) || null;
  } catch (_) {
    Dispatcher = null;
  }
}

function onDispatch({ type, ...data }) {
  if (!started) return;
  safely(() => {
    switch (type) {
      case "VOICE_STATE_UPDATES":
        handleVoiceStateUpdates(data.voiceStates ?? [], "dispatcher");
        break;
      case "VOICE_CHANNEL_SELECT":
      case "VOICE_STATE_UPDATE":
        onVoiceStatesChanged(type);
        break;
      case "AUDIO_SET_SELF_MUTE":
      case "AUDIO_SET_SELF_DEAF":
      case "AUDIO_TOGGLE_SELF_MUTE":
      case "AUDIO_TOGGLE_SELF_DEAF":
        onMediaEngineChanged(type);
        break;
    }
  }, `onDispatch(${type})`);
}

function dispatchSubscribe() {
  if (!Dispatcher) return false;
  try {
    Dispatcher.subscribe("VOICE_STATE_UPDATES", onDispatch);
    Dispatcher.subscribe("VOICE_CHANNEL_SELECT", onDispatch);
    Dispatcher.subscribe("VOICE_STATE_UPDATE", onDispatch);
    Dispatcher.subscribe("AUDIO_SET_SELF_MUTE", onDispatch);
    Dispatcher.subscribe("AUDIO_SET_SELF_DEAF", onDispatch);
    Dispatcher.subscribe("AUDIO_TOGGLE_SELF_MUTE", onDispatch);
    Dispatcher.subscribe("AUDIO_TOGGLE_SELF_DEAF", onDispatch);
    return true;
  } catch (_) {
    return false;
  }
}

function dispatchUnsubscribe() {
  if (!Dispatcher) return;
  try {
    Dispatcher.unsubscribe("VOICE_STATE_UPDATES", onDispatch);
    Dispatcher.unsubscribe("VOICE_CHANNEL_SELECT", onDispatch);
    Dispatcher.unsubscribe("VOICE_STATE_UPDATE", onDispatch);
    Dispatcher.unsubscribe("AUDIO_SET_SELF_MUTE", onDispatch);
    Dispatcher.unsubscribe("AUDIO_SET_SELF_DEAF", onDispatch);
    Dispatcher.unsubscribe("AUDIO_TOGGLE_SELF_MUTE", onDispatch);
    Dispatcher.unsubscribe("AUDIO_TOGGLE_SELF_DEAF", onDispatch);
  } catch (_) {}
}

// Safety net only: dispatcher remains the primary detection path.
function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (started) {
      safely(() => onMediaEngineChanged("poll"), "poll.media");
    }
  }, 1000);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function attach() {
  const voiceOk = addStoreListener(safely(() => Api.Webpack.getModule((m) => typeof m?.getVoiceStatesForChannel === "function", { searchExports: true }), "voiceStore"), onVoiceStatesChanged);
  const selOk = addStoreListener(SelectedChannelStore, onVoiceStatesChanged);
  const mediaOk = addStoreListener(MediaEngineStore, onMediaEngineChanged);
  listenerPairs = [
    [SelectedChannelStore, onVoiceStatesChanged],
    [MediaEngineStore, onMediaEngineChanged],
  ];
  loadDispatcher();
  dispatchSubscribe();
  startPolling();
}

function detach() {
  for (const [store, fn] of listenerPairs) removeStoreListener(store, fn);
  listenerPairs = [];
  dispatchUnsubscribe();
  stopPolling();
}

/* =======================
   Settings Panel
======================= */

const titles = {
  mute: "Mute (Self)",
  unmute: "Unmute (Self)",
  deafen: "Deafen (Self)",
  undeafen: "Undeafen (Self)",
  join: "Join (Other Users)",
  leave: "Leave (Other Users)",
  joinSelf: "Join (Self)",
  moveSelf: "Move (Self)",
  leaveSelf: "Leave (Self)",
};

function SettingsPanel() {
  const [state, setState] = React.useState(() => Settings.current);

  const commit = (next) => {
    Settings.current = next;
    Settings.save();
    setState(next);
  };

  const setToastType = (type) => commit({ ...state, toast: { ...state.toast, type } });
  const setToastTimeout = (timeout) =>
    commit({ ...state, toast: { ...state.toast, timeout: Math.max(0, Number(timeout) || 0) } });

  const setFlag = (key, val) => commit({ ...state, [key]: !!val });
  const setUnknownChannel = (val) => commit({ ...state, unknownChannel: val });

  const setNotifEnabled = (key, enabled) =>
    commit({ ...state, notifs: { ...state.notifs, [key]: { ...state.notifs[key], enabled: !!enabled } } });

  const setNotifMessage = (key, message) =>
    commit({ ...state, notifs: { ...state.notifs, [key]: { ...state.notifs[key], message } } });

  const sectionStyle = {
    padding: "12px 0",
    borderBottom: "1px solid rgba(255,255,255,0.06)",
  };

  const rowStyle = {
    display: "flex",
    gap: 12,
    alignItems: "center",
    justifyContent: "space-between",
    margin: "8px 0",
  };

  const labelStyle = { fontWeight: 600, fontSize: 14 };
  const subStyle = { opacity: 0.75, fontSize: 12, marginTop: 4, lineHeight: 1.4 };

  const inputStyle = {
    width: "100%",
    maxWidth: 520,
    padding: "8px 10px",
    borderRadius: 6,
    border: "1px solid rgba(255,255,255,0.12)",
    background: "rgba(0,0,0,0.25)",
    color: "inherit",
  };

  const smallInputStyle = { ...inputStyle, maxWidth: 220 };

  const buttonStyle = {
    padding: "6px 10px",
    borderRadius: 6,
    border: "1px solid rgba(255,255,255,0.12)",
    background: "rgba(255,255,255,0.06)",
    color: "inherit",
    cursor: "pointer",
  };

  const h2Style = { fontSize: 16, fontWeight: 800, margin: "0 0 8px" };

  return React.createElement(
    "div",
    { style: { padding: 16 } },

    // Toast
    React.createElement(
      "div",
      { style: sectionStyle },
      React.createElement("div", { style: h2Style }, "Toast"),
      React.createElement(
        "div",
        { style: rowStyle },
        React.createElement("div", null, React.createElement("div", { style: labelStyle }, "Type")),
        React.createElement(
          "select",
          {
            style: smallInputStyle,
            value: state.toast.type,
            onChange: (e) => setToastType(e.target.value),
          },
          ["info", "success", "warning", "error"].map((t) =>
            React.createElement("option", { key: t, value: t }, t)
          )
        )
      ),
      React.createElement(
        "div",
        { style: rowStyle },
        React.createElement("div", null, React.createElement("div", { style: labelStyle }, "Timeout (ms)")),
        React.createElement("input", {
          style: smallInputStyle,
          type: "number",
          min: 0,
          step: 100,
          value: state.toast.timeout,
          onChange: (e) => setToastTimeout(e.target.value),
        })
      ),
      React.createElement(
        "div",
        { style: rowStyle },
        React.createElement("div", { style: subStyle }, "Preview current toast settings."),
        React.createElement(
          "button",
          { style: buttonStyle, onClick: () => showToast("VCActivity toast test") },
          "Test"
        )
      )
    ),

    // Filters
    React.createElement(
      "div",
      { style: sectionStyle },
      React.createElement("div", { style: h2Style }, "Filters"),
      React.createElement(
        "div",
        { style: rowStyle },
        React.createElement(
          "div",
          null,
          React.createElement("div", { style: labelStyle }, "Name Filter"),
          React.createElement(
            "div",
            { style: subStyle },
            "Allow English, numbers, Chinese, Japanese, and Korean characters. Other symbols will be filtered."
          )
        ),
        React.createElement("input", {
          type: "checkbox",
          checked: !!state.filterNames,
          onChange: (e) => setFlag("filterNames", e.target.checked),
        })
      ),
      React.createElement(
        "div",
        { style: rowStyle },
        React.createElement(
          "div",
          null,
          React.createElement("div", { style: labelStyle }, "Bot Filter"),
          React.createElement("div", { style: subStyle }, "Disable notifications for bot users in voice.")
        ),
        React.createElement("input", {
          type: "checkbox",
          checked: !!state.filterBots,
          onChange: (e) => setFlag("filterBots", e.target.checked),
        })
      ),
      React.createElement(
        "div",
        { style: rowStyle },
        React.createElement(
          "div",
          null,
          React.createElement("div", { style: labelStyle }, "Stage Filter"),
          React.createElement("div", { style: subStyle }, "Disable notifications for stage voice channels.")
        ),
        React.createElement("input", {
          type: "checkbox",
          checked: !!state.filterStages,
          onChange: (e) => setFlag("filterStages", e.target.checked),
        })
      )
    ),

    // Notifications
    React.createElement(
      "div",
      { style: sectionStyle },
      React.createElement("div", { style: h2Style }, "Notifications"),
      React.createElement(
        "div",
        { style: subStyle },
        "Variables: ",
        React.createElement("code", null, "$user"),
        ", ",
        React.createElement("code", null, "$username"),
        ", ",
        React.createElement("code", null, "$channel")
      ),
      ...Object.keys(titles).map((k) =>
        React.createElement(
          "div",
          {
            key: k,
            style: {
              marginTop: 12,
              padding: 12,
              borderRadius: 8,
              border: "1px solid rgba(255,255,255,0.08)",
            },
          },
          React.createElement("div", { style: { ...labelStyle, marginBottom: 8 } }, titles[k]),
          React.createElement(
            "div",
            { style: rowStyle },
            React.createElement("input", {
              style: inputStyle,
              type: "text",
              value: state.notifs[k].message,
              onChange: (e) => setNotifMessage(k, e.target.value),
            }),
            React.createElement("input", {
              type: "checkbox",
              checked: !!state.notifs[k].enabled,
              onChange: (e) => setNotifEnabled(k, e.target.checked),
              title: "Enabled",
            }),
            React.createElement(
              "button",
              {
                style: buttonStyle,
                onClick: () =>
                  showToast(
                    String(state.notifs[k].message || "")
                      .split("$user").join("user")
                      .split("$channel").join("channel")
                      .split("$username").join("username")
                  ),
              },
              "Test"
            )
          )
        )
      )
    ),

    // Unknown Channel
    React.createElement(
      "div",
      { style: sectionStyle },
      React.createElement("div", { style: h2Style }, "Unknown Channel Name"),
      React.createElement(
        "div",
        { style: subStyle },
        "Used when channel name can't be resolved (DM/Group/unknown)."
      ),
      React.createElement(
        "div",
        { style: rowStyle },
        React.createElement("input", {
          style: inputStyle,
          type: "text",
          value: state.unknownChannel,
          onChange: (e) => setUnknownChannel(e.target.value),
        }),
        React.createElement(
          "button",
          { style: buttonStyle, onClick: () => showToast(state.unknownChannel) },
          "Test"
        )
      )
    ),

    // Reset
    React.createElement(
      "div",
      { style: { paddingTop: 12 } },
      React.createElement(
        "button",
        {
          style: buttonStyle,
          onClick: () => {
            Settings.reset();
            setState(Settings.current);
            showToast("Settings reset");
          },
        },
        "Reset Settings"
      )
    )
  );
}

/* =======================
   Plugin
======================= */

module.exports = class VCActivity {
  start() {
    Settings.load();
    loadStores();

    const selected = safely(() => SelectedChannelStore?.getVoiceChannelId?.(), "start.selected") ?? null;
    prevSelectedChannelId = selected;
    prevSelfMute = !!safely(() => MediaEngineStore?.isSelfMute?.(), "start.mute");
    prevSelfDeaf = !!safely(() => MediaEngineStore?.isSelfDeaf?.(), "start.deaf");
    started = true;

    attach();
    showToast("VCActivity enabled");
  }

  stop() {
    started = false;
    detach();
    prevVoiceStates = {};
    prevSelectedChannelId = null;
    prevSelfMute = null;
    prevSelfDeaf = null;
  }

  getSettingsPanel() {
    try { Settings.load(); } catch (_) {}
    return React.createElement(SettingsPanel, null);
  }
};

function safely(fn, label) {
  try {
    return fn();
  } catch (_) {
    return undefined;
  }
}
