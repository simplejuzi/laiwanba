package com.dsh.toudingci;

import org.json.JSONArray;
import org.json.JSONObject;

import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/** 房间与游戏逻辑（对应网页版 server.js 的行为）。 */
public class Hub {

    public static final int MAX_PLAYERS = 10;
    public static final int MIN_PLAYERS = 2;
    public static final int WRONG_LIMIT = 3;
    static final long RECONNECT_GRACE_MS = 5000L;
    static final long ROOM_IDLE_MS = 60L * 60L * 1000L;

    static final String[] COLORS = {
            "#fb7185", "#38bdf8", "#34d399", "#fbbf24", "#a78bfa",
            "#f97316", "#2dd4bf", "#f472b6", "#818cf8", "#facc15"
    };
    static final String CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ";

    public interface LanProvider {
        int port();
        List<String[]> candidates();
    }

    static class Settings {
        String secondsPerTurn = "none";
        int rounds = 2;
        boolean showCategory = true;
        String theme = "random";
        int tabooLives = 3;
        int ucCount = 0;
        int syHand = 4;
        int diceCount = 5;
        int diceRerolls = 5;
        boolean zjhA23 = true;
        Settings copy() {
            Settings s = new Settings();
            s.secondsPerTurn = secondsPerTurn;
            s.rounds = rounds;
            s.showCategory = showCategory;
            s.theme = theme;
            s.tabooLives = tabooLives;
            s.ucCount = ucCount;
            s.syHand = syHand;
            s.diceCount = diceCount;
            s.diceRerolls = diceRerolls;
            s.zjhA23 = zjhA23;
            return s;
        }
    }

    static class Player {
        String id;
        String name;
        String token;
        String color;
        int score;
        long totalGuessMs;
        boolean connected;
        boolean waiting;
        boolean guessed;
        int wrongGuesses;
        WordBank.Word word;
        Ws socket;
        int lives;
        boolean out;
        String tabooCard;
        String ucWord;
        boolean ucUndercover;
        boolean alive = true;
        String votedFor;
        List<String> syCards;
        int accusedCount;
        int hitCount;
        String lastAccuser;
    }

    static class Result {
        String id;
        String name;
        String word;
        String category;
        boolean guessed;
        int wrongGuesses;
        int score;
    }

    static class Room {
        String code;
        String hostToken;
        Ws hostSocket;
        String hostPlayerId;
        final Map<String, Player> players = new LinkedHashMap<>();
        final Set<Ws> sockets = new HashSet<>();
        String phase = "lobby";
        int round = 0;
        Settings settings = new Settings();
        final Set<String> usedWords = new HashSet<>();
        final List<String> turnOrder = new ArrayList<>();
        int turnIndex = -1;
        String activePlayerId;
        long turnStartedAt;
        long turnEndsAt;
        List<Result> lastResults;
        String roundTheme;
        String game = "headword";
        final Map<String, String> wants = new LinkedHashMap<String, String>();
        TabooState taboo;
        UcState uc;
        SyState sy;
        DiceState dice;
        ZjhState zjh;
        long lastActivity = System.currentTimeMillis();
        long createdAt = System.currentTimeMillis();
    }

    static class SyState {
        String phase = "idle";
        String bankerId;
        boolean reveal;
        java.util.Map<String, String> picks = new java.util.LinkedHashMap<>();
        int handSize = 4;
        int round;
        int remaining = 52;
        int total = 52;
        long dealtAt;
    }

    static class ZjhState {
        String phase = "idle";
        int round = 0;
        long dealtAt;
        boolean revealed;
        java.util.Map<String, java.util.List<String>> hands = new java.util.LinkedHashMap<>();
    }

    static final String[] ZJH_TYPE_NAMES = {"", "单张", "对子", "顺子", "金花", "顺金", "豹子"};

    private static int zjhValue(String card) {
        String r = card == null || card.length() < 2 ? "" : card.substring(1);
        switch (r) {
            case "A": return 14;
            case "K": return 13;
            case "Q": return 12;
            case "J": return 11;
            case "10": return 10;
            case "9": return 9;
            case "8": return 8;
            case "7": return 7;
            case "6": return 6;
            case "5": return 5;
            case "4": return 4;
            case "3": return 3;
            case "2": return 2;
            default: return 0;
        }
    }

    private static int[] zjhEvaluate(java.util.List<String> cards, boolean a23) {
        java.util.List<Integer> vals = new java.util.ArrayList<>();
        for (String c : cards) vals.add(zjhValue(c));
        java.util.Collections.sort(vals, java.util.Collections.reverseOrder());
        boolean flush = cards.size() == 3
                && cards.get(0).charAt(0) == cards.get(1).charAt(0)
                && cards.get(1).charAt(0) == cards.get(2).charAt(0);
        java.util.Set<Integer> uniqSet = new java.util.LinkedHashSet<>(vals);
        java.util.List<Integer> uniq = new java.util.ArrayList<>(uniqSet);
        boolean trip = uniq.size() == 1;
        boolean straight = false;
        int straightHigh = 0;
        if (uniq.size() == 3) {
            if (uniq.get(0) - uniq.get(1) == 1 && uniq.get(1) - uniq.get(2) == 1) {
                straight = true;
                straightHigh = uniq.get(0);
            } else if (a23 && uniq.get(0) == 14 && uniq.get(1) == 3 && uniq.get(2) == 2) {
                straight = true;
                straightHigh = 3;
            }
        }
        int pairRank = 0, kicker = 0;
        if (uniq.size() == 2) {
            int a = vals.get(0), b = vals.get(1), c = vals.get(2);
            pairRank = a == b ? a : (b == c ? b : a);
            kicker = a == b ? c : a;
        }
        if (trip) return new int[]{6, vals.get(0), 0};
        if (straight && flush) return new int[]{5, straightHigh, 0};
        if (flush) return new int[]{4, vals.get(0), vals.get(1)};
        if (straight) return new int[]{3, straightHigh, 0};
        if (pairRank > 0) return new int[]{2, pairRank, kicker};
        return new int[]{1, vals.get(0), vals.get(1)};
    }

    private static int zjhCompare(int[] a, int[] b) {
        for (int i = 0; i < Math.max(a.length, b.length); i++) {
            int av = i < a.length ? a[i] : 0;
            int bv = i < b.length ? b[i] : 0;
            if (av != bv) return av - bv;
        }
        return 0;
    }

    private void startZjhGame(Room room, Ws ws) {
        java.util.List<Player> players = new java.util.ArrayList<>(room.players.values());
        if (players.size() < 2) { error(ws, "NOT_ENOUGH_PLAYERS", "至少 2 人才能发牌"); return; }
        java.util.List<String> deck = buildDeck();
        ZjhState z = new ZjhState();
        z.phase = "playing";
        z.round = (room.zjh == null ? 0 : room.zjh.round) + 1;
        z.dealtAt = System.currentTimeMillis();
        int cursor = 0;
        for (Player p : players) {
            java.util.List<String> hand = new java.util.ArrayList<>();
            for (int i = 0; i < 3 && cursor < deck.size(); i++) hand.add(deck.get(cursor++));
            z.hands.put(p.id, hand);
            p.waiting = false;
        }
        room.zjh = z;
        room.phase = "playing";
        broadcast(room);
    }

    private void zjhDeal(Room room, Ws ws) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以发牌"); return; }
        startZjhGame(room, ws);
    }

    private void zjhReveal(Room room, Ws ws) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以摊牌"); return; }
        if (room.zjh == null || room.zjh.hands.isEmpty()) { error(ws, "BAD_PHASE", "还没发牌"); return; }
        room.zjh.revealed = true;
        room.zjh.phase = "finished";
        room.phase = "finished";
        broadcast(room);
    }

    static class DiceState {
        String phase = "idle";
        int count = 5;
        int round;
        final List<String> order = new ArrayList<String>();
        int turnIndex;
        String turnPlayerId;
        String bidPlayerId;
        int bidCount;
        int bidFace;
        boolean bidPure;
        String bidMode = "fly";
        boolean hasBid;
        final List<String[]> history = new ArrayList<String[]>();
        final Map<String, int[]> dice = new LinkedHashMap<String, int[]>();
        final Map<String, Integer> rerolls = new LinkedHashMap<String, Integer>();
        final List<String> rerolledBy = new ArrayList<String>();
        int rerollLimit = 1;
        String loserId;
        String targetId;
        String openerId;
        String openKind;
        int openFace;
        int pureCount = -1;
        int flyCount = -1;
        int multiplier = 1;
        int actual;
        boolean success;
        boolean reveal;
    }

    static class TabooState {
        int lives = 3;
        final List<String[]> log = new ArrayList<>();
        String pendingAccuser;
        String pendingTarget;
        String winner;
    }

    static class UcState {
        String civilianWord;
        String undercoverWord;
        int round = 1;
        String phase = "describe";
        final List<String> order = new ArrayList<>();
        int speakerIndex = 0;
        final Map<String, String> votes = new LinkedHashMap<String, String>();
        boolean lastTie;
        String eliminatedName;
        boolean eliminatedWasUc;
        final List<String> tiedNames = new ArrayList<String>();
        String winner;
    }

    private final Map<String, Room> rooms = new ConcurrentHashMap<>();
    private final WordBank bank;
    private final LanProvider lan;
    private final Random random = new Random();
    private final SecureRandom secure = new SecureRandom();

    private final Deck deck;

    public Hub(WordBank bank, Deck deck, LanProvider lan) {
        this.bank = bank;
        this.deck = deck;
        this.lan = lan;
    }

    public int roomCount() { return rooms.size(); }

    /** 首页房间列表。 */
    public String roomsInfo() {
        List<Room> list = new ArrayList<Room>(rooms.values());
        Collections.sort(list, new Comparator<Room>() {
            public int compare(Room a, Room b) {
                return Long.compare(b.createdAt, a.createdAt);
            }
        });
        JArr arr = new JArr();
        int n = 0;
        for (Room room : list) {
            if (room.players.isEmpty()) continue;
            if (n++ >= 20) break;
            JObj o = new JObj();
            o.put("code", room.code);
            o.put("game", room.game);
            o.put("gameName", gameName(room.game));
            o.put("phase", room.phase);
            o.put("players", room.players.size());
            Player hostPlayer = room.hostPlayerId == null ? null : room.players.get(room.hostPlayerId);
            o.put("hostName", hostPlayer == null ? "" : hostPlayer.name);
            JArr names = new JArr();
            int m = 0;
            for (Player p : room.players.values()) {
                if (m++ >= 6) break;
                names.put(p.name);
            }
            o.put("names", names);
            arr.put(o);
        }
        JObj root = new JObj();
        root.put("rooms", arr);
        return root.toString();
    }

    /** 给扫码页用的房间概要。 */
    public String roomInfo(String codeRaw) {
        String code = codeRaw == null ? "" : codeRaw.trim().toUpperCase();
        Room room = rooms.get(code);
        JObj o = new JObj();
        if (room == null) {
            o.put("exists", false);
            o.put("roomCode", code);
            return o.toString();
        }
        o.put("exists", true);
        o.put("roomCode", room.code);
        o.put("game", room.game);
        o.put("gameName", gameName(room.game));
        o.put("phase", room.phase);
        o.put("players", room.players.size());
        Player hostPlayer = room.hostPlayerId == null ? null : room.players.get(room.hostPlayerId);
        o.put("hostName", hostPlayer == null ? "" : hostPlayer.name);
        JArr names = new JArr();
        int n = 0;
        for (Player p : room.players.values()) {
            if (n++ >= 10) break;
            names.put(p.name);
        }
        o.put("names", names);
        return o.toString();
    }

    // ---------------- 工具 ----------------

    private String randToken() {
        byte[] b = new byte[16];
        secure.nextBytes(b);
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x));
        return sb.toString();
    }

    private String randId() {
        byte[] b = new byte[8];
        secure.nextBytes(b);
        StringBuilder sb = new StringBuilder("p_");
        for (byte x : b) sb.append(String.format("%02x", x));
        return sb.toString();
    }

    private static boolean safeEqual(String a, String b) {
        if (a == null || b == null) return false;
        if (a.length() != b.length()) return false;
        int diff = 0;
        for (int i = 0; i < a.length(); i++) diff |= a.charAt(i) ^ b.charAt(i);
        return diff == 0;
    }

    private String makeRoomCode() {
        for (int t = 0; t < 2000; t++) {
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 4; i++) sb.append(CODE_CHARS.charAt(secure.nextInt(CODE_CHARS.length())));
            if (!rooms.containsKey(sb.toString())) return sb.toString();
        }
        throw new IllegalStateException("无法生成房间码");
    }

    private static String normalizeName(String raw) {
        if (raw == null) return "";
        String s = raw.replaceAll("[\\u0000-\\u001f\\u007f]", " ").trim().replaceAll("\\s+", " ");
        return s;
    }

    private static boolean validName(String name) {
        int len = name.codePointCount(0, name.length());
        return len >= 1 && len <= 12;
    }

    private static boolean nameTaken(Room room, String name) {
        String key = WordBank.normalize(name);
        for (Player p : room.players.values()) {
            if (WordBank.normalize(p.name).equals(key)) return true;
        }
        return false;
    }

    private String pickColor(Room room) {
        Set<String> used = new HashSet<>();
        for (Player p : room.players.values()) used.add(p.color);
        for (String c : COLORS) if (!used.contains(c)) return c;
        return COLORS[room.players.size() % COLORS.length];
    }

    private void send(Ws ws, JSONObject o) {
        if (ws != null) ws.send(o.toString());
    }

    private void error(Ws ws, String code, String message) {
        JObj o = new JObj();
        o.put("type", "error");
        o.put("code", code);
        o.put("message", message);
        send(ws, o);
    }

    // ---------------- 连接 ----------------

    public void onSocketClosed(Ws ws) {
        if (ws.roomCode == null) return;
        Room room = rooms.get(ws.roomCode);
        if (room == null) return;
        synchronized (room) {
            room.sockets.remove(ws);
            if (ws.playerId != null) {
                Player p = room.players.get(ws.playerId);
                if (p != null && p.socket == ws) {
                    p.socket = null;
                    p.connected = false;
                    if ("playing".equals(room.phase) && p.id.equals(room.activePlayerId) && room.turnEndsAt > 0) {
                        room.turnEndsAt = Math.min(room.turnEndsAt, System.currentTimeMillis() + RECONNECT_GRACE_MS);
                    }
                }
            }
            if (room.hostSocket == ws) room.hostSocket = null;
            room.lastActivity = System.currentTimeMillis();
            broadcast(room);
        }
    }

    public void onMessage(Ws ws, String raw) {
        JSONObject msg;
        try {
            msg = new JSONObject(raw);
        } catch (Exception e) {
            error(ws, "BAD_JSON", "消息格式错误");
            return;
        }
        String type = msg.optString("type", "");
        if (type.isEmpty()) {
            error(ws, "BAD_MESSAGE", "消息格式错误");
            return;
        }
        try {
            if ("create_room".equals(type)) { createRoom(ws, msg); return; }
            if ("join_room".equals(type)) { joinRoom(ws, msg); return; }
            if ("resume".equals(type)) { resume(ws, msg); return; }

            Room room = boundRoom(ws);
            if (room == null) return;
            synchronized (room) {
                if ("start_game".equals(type)) startGame(room, ws);
                else if ("next_round".equals(type)) nextRound(room, ws);
                else if ("end_round".equals(type)) endRoundCmd(room, ws);
                else if ("finish_game".equals(type)) finishCmd(room, ws);
                else if ("return_lobby".equals(type)) returnLobbyCmd(room, ws);
                else if ("sy_reorder".equals(type)) syReorder(room, ws, msg);
                else if ("sy_open".equals(type)) syOpen(room, ws);
                else if ("sy_pick".equals(type)) syPick(room, ws, msg);
                else if ("update_settings".equals(type)) updateSettings(room, ws, msg);
                else if ("rename_player".equals(type)) renamePlayer(room, ws, msg);
                else if ("kick_player".equals(type)) kick(room, ws, msg);
                else if ("skip_turn".equals(type)) skipTurn(room, ws);
                else if ("submit_guess".equals(type)) submitGuess(room, ws, msg);
                else if ("sy_deal".equals(type)) syDeal(room, ws);
                else if ("sy_banker".equals(type)) syBanker(room, ws, msg);
                else if ("dice_start".equals(type)) diceStartCmd(room, ws);
                else if ("dice_bid".equals(type)) diceBidDisabled(room, ws);
                else if ("dice_reroll".equals(type)) diceReroll(room, ws);
                else if ("dice_open".equals(type)) diceOpen(room, ws, msg);
                else if ("zjh_deal".equals(type)) zjhDeal(room, ws);
                else if ("zjh_reveal".equals(type)) zjhReveal(room, ws);
                else if ("dice_next".equals(type)) diceNext(room, ws);
                else if ("want_game".equals(type)) wantGame(room, ws, msg);
                else if ("switch_game".equals(type)) switchGame(room, ws, msg);
                else if ("taboo_accuse".equals(type)) tabooAccuse(room, ws, msg);
                else if ("taboo_judge".equals(type)) tabooJudge(room, ws, msg);
                else if ("taboo_reset".equals(type)) tabooReset(room, ws);
                else if ("uc_next".equals(type)) ucNext(room, ws);
                else if ("uc_vote".equals(type)) ucVote(room, ws, msg);
                else if ("uc_tally".equals(type)) ucTally(room, ws);
                else if ("uc_next_round".equals(type)) ucNextRound(room, ws);
                else error(ws, "UNKNOWN_TYPE", "未知消息类型");
            }
        } catch (Exception e) {
            error(ws, "SERVER_ERROR", "服务器处理消息时出错了");
        }
    }

    private Room boundRoom(Ws ws) {
        if (ws.roomCode == null) {
            error(ws, "NOT_IN_ROOM", "你还没有进入房间");
            return null;
        }
        Room room = rooms.get(ws.roomCode);
        if (room == null) {
            error(ws, "ROOM_NOT_FOUND", "房间已失效，请重新扫码");
            return null;
        }
        return room;
    }

    private void createRoom(Ws ws, JSONObject msg) {
        if (ws.roomCode != null) {
            error(ws, "ALREADY_IN_ROOM", "你已经在房间里了");
            return;
        }
        boolean joinAsPlayer = msg.optBoolean("joinAsPlayer", true);
        String name = normalizeName(msg.optString("nickname", ""));
        if (joinAsPlayer && !validName(name)) {
            error(ws, "NAME_INVALID", "昵称需要 1–12 个字");
            return;
        }
        Room room = new Room();
        room.code = makeRoomCode();
        room.hostToken = randToken();
        rooms.put(room.code, room);

        Player player = null;
        if (joinAsPlayer) {
            player = newPlayer(room, name, false);
            room.hostPlayerId = player.id;
        }
        bind(ws, room, player, true);

        JObj out = new JObj();
        out.put("type", "room_created");
        out.put("roomCode", room.code);
        out.put("hostToken", room.hostToken);
        out.put("playerToken", player == null ? JSONObject.NULL : player.token);
        out.put("playerId", player == null ? JSONObject.NULL : player.id);
        send(ws, out);
        broadcast(room);
    }

    private void joinRoom(Ws ws, JSONObject msg) {
        if (ws.roomCode != null) {
            error(ws, "ALREADY_IN_ROOM", "你已经在房间里了");
            return;
        }
        String code = msg.optString("roomCode", "").trim().toUpperCase();
        Room room = rooms.get(code);
        if (room == null) {
            error(ws, "ROOM_NOT_FOUND", "找不到这个房间，请确认已连上房主热点并重新扫码");
            return;
        }
        String name = normalizeName(msg.optString("nickname", ""));
        if (!validName(name)) {
            error(ws, "NAME_INVALID", "昵称需要 1–12 个字");
            return;
        }
        synchronized (room) {
            if (nameTaken(room, name)) {
                error(ws, "NAME_TAKEN", "这个昵称已经被用了，换一个吧");
                return;
            }
            if (room.players.size() >= MAX_PLAYERS) {
                error(ws, "ROOM_FULL", "房间最多 " + MAX_PLAYERS + " 人，已经满了");
                return;
            }
            boolean waiting = "playing".equals(room.phase);
            Player player = newPlayer(room, name, waiting);
            bind(ws, room, player, false);
            JObj out = new JObj();
            out.put("type", "joined");
            out.put("roomCode", room.code);
            out.put("playerToken", player.token);
            out.put("playerId", player.id);
            send(ws, out);
            broadcast(room);
        }
    }

    private void resume(Ws ws, JSONObject msg) {
        String code = msg.optString("roomCode", "").trim().toUpperCase();
        Room room = rooms.get(code);
        if (room == null) {
            error(ws, "RESUME_FAILED", "房间已失效，请重新扫码");
            return;
        }
        String hostToken = msg.optString("hostToken", "");
        String playerToken = msg.optString("playerToken", "");
        synchronized (room) {
            boolean hostOk = !hostToken.isEmpty() && safeEqual(hostToken, room.hostToken);
            Player player = null;
            if (!playerToken.isEmpty()) {
                for (Player p : room.players.values()) {
                    if (safeEqual(p.token, playerToken)) { player = p; break; }
                }
            }
            if (!hostOk && player == null) {
                error(ws, "RESUME_FAILED", "房间已失效，请重新扫码");
                return;
            }
            bind(ws, room, player, hostOk);
            broadcast(room);
        }
    }

    private Player newPlayer(Room room, String name, boolean waiting) {
        Player p = new Player();
        p.id = randId();
        p.name = name;
        p.token = randToken();
        p.color = pickColor(room);
        p.waiting = waiting;
        room.players.put(p.id, p);

        if ("playing".equals(room.phase)) {
            if ("taboo".equals(room.game)) {
                p.lives = room.taboo != null && room.taboo.lives > 0 ? room.taboo.lives : 3;
                p.out = false;
                p.tabooCard = drawTabooCard(room);
            } else if ("undercover".equals(room.game)) {
                p.alive = false;
                p.waiting = true;
                p.ucWord = null;
            } else {
                p.waiting = true;
            }
        }
        return p;
    }

    private void bind(Ws ws, Room room, Player player, boolean host) {
        if (ws.roomCode != null) detach(ws);
        ws.roomCode = room.code;
        ws.isHost = host;
        room.sockets.add(ws);

        if (player != null) {
            if (player.socket != null && player.socket != ws) {
                player.socket.isHost = false;
                player.socket.close(4001, "replaced");
            }
            player.socket = ws;
            player.connected = true;
            ws.playerId = player.id;
        } else {
            ws.playerId = null;
        }

        if (host) {
            if (room.hostSocket != null && room.hostSocket != ws) {
                room.hostSocket.close(4001, "replaced");
            }
            room.hostSocket = ws;
        }
        room.lastActivity = System.currentTimeMillis();
    }

    private void detach(Ws ws) {
        if (ws.roomCode == null) return;
        Room room = rooms.get(ws.roomCode);
        if (room != null) {
            synchronized (room) {
                room.sockets.remove(ws);
                if (ws.playerId != null) {
                    Player p = room.players.get(ws.playerId);
                    if (p != null && p.socket == ws) {
                        p.socket = null;
                        p.connected = false;
                    }
                }
                if (room.hostSocket == ws) room.hostSocket = null;
            }
        }
        ws.roomCode = null;
        ws.playerId = null;
        ws.isHost = false;
    }

    // ---------------- 状态 ----------------

    private void broadcast(Room room) {
        room.lastActivity = System.currentTimeMillis();
        List<Ws> list = new ArrayList<>(room.sockets);
        for (Ws ws : list) {
            JSONObject state = buildState(room, ws);
            JObj o = new JObj();
            o.put("type", "state");
            o.put("state", state);
            ws.send(o.toString());
        }
    }

    private static final int FAST_TURN = Integer.getInteger("toudingci.fastTurn", 0);

    private int turnSeconds(Room room) {
        if ("none".equals(room.settings.secondsPerTurn)) return 0;
        if (FAST_TURN > 0) return FAST_TURN;
        if ("auto".equals(room.settings.secondsPerTurn)) return room.turnOrder.size() >= 6 ? 45 : 60;
        try { return Integer.parseInt(room.settings.secondsPerTurn); } catch (Exception e) { return 60; }
    }

    private JSONObject buildState(Room room, Ws ws) {
        JObj st = new JObj();
        st.put("roomCode", room.code);
        st.put("game", room.game);
        st.put("gameName", gameName(room.game));
        st.put("phase", room.phase);
        st.put("round", room.round);
        st.put("totalRounds", room.settings.rounds);
        JObj settings = new JObj();
        settings.put("secondsPerTurn", room.settings.secondsPerTurn);
        settings.put("rounds", room.settings.rounds);
        settings.put("showCategory", room.settings.showCategory);
        settings.put("theme", room.settings.theme);
        settings.put("tabooLives", room.settings.tabooLives);
        settings.put("ucCount", room.settings.ucCount);
        settings.put("syHand", room.settings.syHand);
        settings.put("diceCount", room.settings.diceCount);
        settings.put("diceRerolls", room.settings.diceRerolls);
        settings.put("zjhA23", room.settings.zjhA23);
        st.put("settings", settings);
        st.put("serverNow", System.currentTimeMillis());

        String selfId = ws.playerId;
        boolean isHost = ws.isHost && room.hostSocket == ws;
        Player self = selfId == null ? null : room.players.get(selfId);
        boolean isHostOnly = isHost && self == null;
        boolean viewerWaiting = self != null && self.waiting && "playing".equals(room.phase);

        JArr players = new JArr();
        for (Player p : room.players.values()) {
            JObj o = new JObj();
            o.put("id", p.id);
            o.put("name", p.name);
            o.put("color", p.color);
            o.put("score", p.score);
            o.put("connected", p.connected);
            o.put("waiting", p.waiting);
            o.put("guessed", p.guessed);
            o.put("wrongGuesses", p.wrongGuesses);
            o.put("isHostPlayer", p.id.equals(room.hostPlayerId));

            boolean isSelf = self != null && p.id.equals(self.id);
            boolean showWord = false;
            if ("playing".equals(room.phase)) {
                if (viewerWaiting) showWord = false;
                else if (isHostOnly) showWord = true;
                else if (!isSelf) showWord = true;
                else showWord = p.guessed;
            } else if ("roundEnd".equals(room.phase)) {
                showWord = true;
            }
            o.put("word", showWord && p.word != null ? p.word.word : JSONObject.NULL);

            String category = null;
            if (room.settings.showCategory && p.word != null && !viewerWaiting
                    && ("playing".equals(room.phase) || "roundEnd".equals(room.phase))) {
                category = p.word.category;
            }
            o.put("category", category == null ? JSONObject.NULL : category);

            if ("taboo".equals(room.game)) {
                o.put("lives", p.lives);
                o.put("out", p.out);
                boolean canSeeCard = !isSelf || isHostOnly;
                o.put("tabooCard", canSeeCard && p.tabooCard != null ? p.tabooCard : JSONObject.NULL);
                o.put("accusedCount", p.accusedCount);
                o.put("hitCount", p.hitCount);
                o.put("lastAccuser", p.lastAccuser == null ? JSONObject.NULL : p.lastAccuser);
            } else if ("undercover".equals(room.game)) {
                o.put("alive", p.alive);
                o.put("ucUndercover", (p.alive || "finished".equals(room.phase)) ? p.ucUndercover : JSONObject.NULL);
                boolean canSeeWord = isSelf || isHostOnly || !p.alive || "finished".equals(room.phase);
                o.put("ucWord", canSeeWord && p.ucWord != null ? p.ucWord : JSONObject.NULL);
                o.put("votedFor", isSelf ? JSONObject.NULL
                        : (p.votedFor == null ? JSONObject.NULL : p.votedFor));
                o.put("hasVoted", p.votedFor != null);
            }
            players.put(o);
        }
        st.put("players", players);
        st.put("selfId", selfId == null ? JSONObject.NULL : selfId);
        st.put("isHost", isHost);
        st.put("isHostOnly", isHostOnly);
        st.put("hostConnected", room.hostSocket != null);
        st.put("activePlayerId", room.activePlayerId == null ? JSONObject.NULL : room.activePlayerId);
        st.put("turnEndsAt", room.turnEndsAt > 0 ? room.turnEndsAt : JSONObject.NULL);
        st.put("turnStartedAt", room.turnStartedAt > 0 ? room.turnStartedAt : JSONObject.NULL);

        if (("roundEnd".equals(room.phase) || "finished".equals(room.phase)) && room.lastResults != null) {
            JArr arr = new JArr();
            for (Result r : room.lastResults) {
                JObj o = new JObj();
                o.put("id", r.id);
                o.put("name", r.name);
                o.put("word", r.word);
                if (room.settings.showCategory) o.put("category", r.category == null ? JSONObject.NULL : r.category);
                o.put("guessed", r.guessed);
                o.put("wrongGuesses", r.wrongGuesses);
                o.put("score", r.score);
                arr.put(o);
            }
            st.put("lastRoundResults", arr);
        } else {
            st.put("lastRoundResults", JSONObject.NULL);
        }

        if ("finished".equals(room.phase)) st.put("finalRanking", ranking(room));
        else st.put("finalRanking", JSONObject.NULL);

        st.put("wrongLimit", WRONG_LIMIT);
        st.put("maxPlayers", MAX_PLAYERS);
        st.put("minPlayers", MIN_PLAYERS);
        st.put("usedWordsCount", room.usedWords.size());

        if ("shuiyu".equals(room.game)) {
            JObj syObj = new JObj();
            SyState sy = room.sy;
            syObj.put("phase", sy == null ? "idle" : sy.phase);
            syObj.put("bankerId", sy == null || sy.bankerId == null ? JSONObject.NULL : sy.bankerId);
            syObj.put("handSize", sy == null ? (room.settings.syHand > 0 ? room.settings.syHand : 4) : sy.handSize);
            syObj.put("round", sy == null ? 0 : sy.round);
            syObj.put("remaining", sy == null ? 52 : sy.remaining);
            syObj.put("total", sy == null ? 52 : sy.total);
            syObj.put("dealtAt", sy == null ? 0L : sy.dealtAt);
            JArr myCards = new JArr();
            if (sy != null && self != null && self.syCards != null) {
                for (String c : self.syCards) myCards.put(c);
            }
            syObj.put("cards", sy == null ? JSONObject.NULL : myCards);

            JObj picksObj = new JObj();
            JArr tableArr = new JArr();
            if (sy != null) {
                for (java.util.Map.Entry<String, String> e : sy.picks.entrySet()) picksObj.put(e.getKey(), e.getValue());
                for (Player pl : room.players.values()) {
                    if (pl.syCards == null) continue;
                    boolean isBanker = pl.id.equals(sy.bankerId);
                    String mode = isBanker ? "banker" : sy.picks.get(pl.id);
                    boolean topVisible = "zoushui".equals(mode) || "qiang".equals(mode);
                    JObj row = new JObj();
                    row.put("playerId", pl.id);
                    row.put("name", pl.name);
                    row.put("banker", isBanker);
                    row.put("mode", mode == null ? JSONObject.NULL : mode);
                    row.put("count", pl.syCards.size());
                    boolean revealed = sy.reveal;
                    row.put("top", (topVisible || revealed) && !pl.syCards.isEmpty() ? pl.syCards.get(0) : JSONObject.NULL);
                    row.put("revealed", revealed);
                    if (revealed) {
                        JArr all = new JArr();
                        for (String c : pl.syCards) all.put(c);
                        row.put("cards", all);
                    } else {
                        row.put("cards", JSONObject.NULL);
                    }
                    tableArr.put(row);
                }
            }
            syObj.put("reveal", sy != null && sy.reveal);
            syObj.put("myPick", self == null || sy == null || !sy.picks.containsKey(self.id) ? JSONObject.NULL : sy.picks.get(self.id));
            syObj.put("picks", picksObj);
            syObj.put("table", tableArr);
            st.put("sy", syObj);
        } else {
            st.put("sy", JSONObject.NULL);
        }

        if ("zjh".equals(room.game)) {
            JObj zObj = new JObj();
            ZjhState z = room.zjh;
            zObj.put("phase", z == null ? "idle" : z.phase);
            zObj.put("round", z == null ? 0 : z.round);
            zObj.put("revealed", z != null && z.revealed);
            zObj.put("a23", room.settings.zjhA23);
            if (z != null && self != null && z.hands.containsKey(self.id)) {
                JArr mine = new JArr();
                for (String c : z.hands.get(self.id)) mine.put(c);
                zObj.put("myCards", mine);
            } else {
                zObj.put("myCards", JSONObject.NULL);
            }
            JArr rows = new JArr();
            JArr winners = new JArr();
            if (z != null) {
                int bestType = -1, best1 = -1, best2 = -1;
                for (Player pl : room.players.values()) {
                    if (!z.hands.containsKey(pl.id)) continue;
                    int[] ev = zjhEvaluate(z.hands.get(pl.id), room.settings.zjhA23);
                    if (bestType < 0 || zjhCompare(ev, new int[]{bestType, best1, best2}) > 0) {
                        bestType = ev[0]; best1 = ev[1]; best2 = ev[2];
                    }
                    JObj row = new JObj();
                    row.put("playerId", pl.id);
                    row.put("name", pl.name);
                    row.put("count", z.hands.get(pl.id).size());
                    if (z.revealed) {
                        JArr cs = new JArr();
                        for (String c : z.hands.get(pl.id)) cs.put(c);
                        row.put("cards", cs);
                        row.put("type", ev[0]);
                        row.put("typeName", ZJH_TYPE_NAMES[ev[0]]);
                    } else {
                        row.put("cards", JSONObject.NULL);
                        row.put("type", JSONObject.NULL);
                        row.put("typeName", JSONObject.NULL);
                    }
                    rows.put(row);
                }
                if (z.revealed && bestType >= 0) {
                    for (Player pl : room.players.values()) {
                        if (!z.hands.containsKey(pl.id)) continue;
                        int[] ev = zjhEvaluate(z.hands.get(pl.id), room.settings.zjhA23);
                        if (zjhCompare(ev, new int[]{bestType, best1, best2}) == 0) winners.put(pl.id);
                    }
                }
            }
            zObj.put("rows", rows);
            zObj.put("winners", winners);
            st.put("zjh", zObj);
        } else {
            st.put("zjh", JSONObject.NULL);
        }

        if ("dice".equals(room.game)) {
            JObj dObj = new JObj();
            DiceState d = room.dice;
            dObj.put("phase", d == null ? "idle" : d.phase);
            dObj.put("count", d == null ? (room.settings.diceCount > 0 ? room.settings.diceCount : 5) : d.count);
            dObj.put("round", d == null ? 0 : d.round);
            dObj.put("turnPlayerId", JSONObject.NULL);
            dObj.put("targetId", d == null || d.targetId == null ? JSONObject.NULL : d.targetId);
            if (d != null && d.hasBid) {
                JObj bid = new JObj();
                bid.put("playerId", d.bidPlayerId);
                bid.put("count", d.bidCount);
                bid.put("face", d.bidFace);
                bid.put("pure", d.bidPure);
                bid.put("mode", d.bidMode);
                dObj.put("bid", bid);
            } else {
                dObj.put("bid", JSONObject.NULL);
            }
            JArr hist = new JArr();
            if (d != null) {
                int from = Math.max(0, d.history.size() - 12);
                for (int i = from; i < d.history.size(); i++) {
                    String[] row = d.history.get(i);
                    JObj h = new JObj();
                    h.put("name", row[0]);
                    h.put("count", Integer.parseInt(row[1]));
                    h.put("face", Integer.parseInt(row[2]));
                    h.put("pure", "1".equals(row[3]));
                    h.put("type", row.length > 4 ? row[4] : "bid");
                    h.put("mode", row.length > 5 ? row[5] : "fly");
                    hist.put(h);
                }
            }
            dObj.put("history", hist);
            JObj mins = new JObj();
            int pcount = d == null ? room.players.size() : d.order.size();
            mins.put("one", minFor("one", pcount));
            mins.put("pure", minFor("pure", pcount));
            mins.put("fly", minFor("fly", pcount));
            dObj.put("minima", mins);
            dObj.put("playerCount", pcount);
            JArr mine = new JArr();
            if (d != null && self != null && d.dice.containsKey(self.id)) {
                for (int v : d.dice.get(self.id)) mine.put(v);
            }
            dObj.put("myDice", d == null || self == null ? JSONObject.NULL : mine);
            dObj.put("myRerolls", d == null || self == null || !d.rerolls.containsKey(self.id)
                    ? 0 : d.rerolls.get(self.id));
            dObj.put("rerollLimit", d == null ? 1 : d.rerollLimit);
            JArr rerolled = new JArr();
            if (d != null) {
                int from = Math.max(0, d.rerolledBy.size() - 6);
                for (int i = from; i < d.rerolledBy.size(); i++) rerolled.put(d.rerolledBy.get(i));
            }
            dObj.put("rerolledBy", rerolled);
            if (d != null && d.reveal) {
                JArr all = new JArr();
                for (Map.Entry<String, int[]> e : d.dice.entrySet()) {
                    Player dp = room.players.get(e.getKey());
                    JObj row = new JObj();
                    row.put("playerId", e.getKey());
                    row.put("name", dp == null ? "" : dp.name);
                    JArr vals = new JArr();
                    for (int v : e.getValue()) vals.put(v);
                    row.put("dice", vals);
                    all.put(row);
                }
                dObj.put("allDice", all);
            } else {
                dObj.put("allDice", JSONObject.NULL);
            }
            dObj.put("loserId", d == null || d.loserId == null ? JSONObject.NULL : d.loserId);
            dObj.put("openerId", d == null || d.openerId == null ? JSONObject.NULL : d.openerId);
            Player openerP = d == null || d.openerId == null ? null : room.players.get(d.openerId);
            dObj.put("openerName", openerP == null ? JSONObject.NULL : openerP.name);
            dObj.put("openKind", d == null || d.openKind == null ? JSONObject.NULL : d.openKind);
            dObj.put("openFace", d == null || d.openFace == 0 ? JSONObject.NULL : d.openFace);
            dObj.put("pureCount", d == null || d.pureCount < 0 ? JSONObject.NULL : d.pureCount);
            dObj.put("flyCount", d == null || d.flyCount < 0 ? JSONObject.NULL : d.flyCount);
            dObj.put("multiplier", d == null ? 1 : d.multiplier);
            dObj.put("actual", d == null || !d.reveal ? JSONObject.NULL : d.actual);
            dObj.put("success", d == null || !d.reveal ? JSONObject.NULL : d.success);
            st.put("dice", dObj);
        } else {
            st.put("dice", JSONObject.NULL);
        }

        if ("taboo".equals(room.game)) {
            JObj t = new JObj();
            t.put("lives", room.taboo == null ? 3 : room.taboo.lives);
            JArr logs = new JArr();
            if (room.taboo != null) {
                int from = Math.max(0, room.taboo.log.size() - 8);
                for (int i = from; i < room.taboo.log.size(); i++) {
                    String[] row = room.taboo.log.get(i);
                    JObj r = new JObj();
                    r.put("name", row[0]);
                    r.put("card", row[1]);
                    r.put("lives", Integer.parseInt(row[2]));
                    r.put("by", row.length > 3 ? row[3] : "");
                    logs.put(r);
                }
            }
            t.put("log", logs);
            t.put("winner", room.taboo == null || room.taboo.winner == null
                    ? JSONObject.NULL : room.taboo.winner);
            st.put("taboo", t);
        } else {
            st.put("taboo", JSONObject.NULL);
        }

        if ("undercover".equals(room.game)) {
            JObj u = new JObj();
            UcState uc = room.uc;
            u.put("phase", uc == null ? "deal" : uc.phase);
            u.put("round", uc == null ? 1 : uc.round);
            String speakerId = null;
            if (uc != null && uc.speakerIndex < uc.order.size()) speakerId = uc.order.get(uc.speakerIndex);
            u.put("speakerId", speakerId == null ? JSONObject.NULL : speakerId);
            int aliveCount = 0;
            for (Player p : room.players.values()) if (p.alive) aliveCount++;
            u.put("aliveCount", aliveCount);
            JObj votes = new JObj();
            if (uc != null) {
                for (Map.Entry<String, String> e : uc.votes.entrySet()) votes.put(e.getKey(), e.getValue());
            }
            u.put("votes", votes);
            if (uc != null && ("result".equals(uc.phase) || "finished".equals(uc.phase))) {
                JObj le = new JObj();
                le.put("tie", uc.lastTie);
                if (uc.lastTie) {
                    JArr names = new JArr();
                    for (String n : uc.tiedNames) names.put(n);
                    le.put("names", names);
                } else if (uc.eliminatedName != null) {
                    le.put("name", uc.eliminatedName);
                    le.put("wasUndercover", uc.eliminatedWasUc);
                }
                u.put("lastEliminated", le);
            } else {
                u.put("lastEliminated", JSONObject.NULL);
            }
            u.put("winner", uc == null || uc.winner == null ? JSONObject.NULL : uc.winner);
            if (uc != null && (uc.winner != null || isHostOnly || "finished".equals(room.phase))) {
                JObj hint = new JObj();
                hint.put("civilian", uc.civilianWord);
                hint.put("undercover", uc.undercoverWord);
                u.put("pairHint", hint);
            } else {
                u.put("pairHint", JSONObject.NULL);
            }
            st.put("uc", u);
        } else {
            st.put("uc", JSONObject.NULL);
        }
        st.put("roundTheme", room.roundTheme == null ? JSONObject.NULL : room.roundTheme);

        JArr themes = new JArr();
        for (Map.Entry<String, Integer> e : bank.getThemeCounts().entrySet()) {
            JObj t = new JObj();
            t.put("name", e.getKey());
            t.put("count", e.getValue());
            themes.put(t);
        }
        st.put("themes", themes);

        JArr wantsArr = new JArr();
        for (Map.Entry<String, String> e : room.wants.entrySet()) {
            Player wp = room.players.get(e.getKey());
            if (wp == null) continue;
            JObj w = new JObj();
            w.put("playerId", wp.id);
            w.put("name", wp.name);
            w.put("game", e.getValue());
            wantsArr.put(w);
        }
        st.put("wants", wantsArr);
        String myWant = ws.playerId == null ? null : room.wants.get(ws.playerId);
        st.put("myWant", myWant == null ? JSONObject.NULL : myWant);

        if (isHost) {
            JArr cand = new JArr();
            for (String[] c : lan.candidates()) {
                JObj o = new JObj();
                o.put("name", c[0]);
                o.put("address", c[1]);
                o.put("url", "http://" + c[1] + ":" + lan.port());
                cand.put(o);
            }
            st.put("lanCandidates", cand);
            st.put("port", lan.port());
        } else {
            st.put("lanCandidates", JSONObject.NULL);
            st.put("port", JSONObject.NULL);
        }
        return st;
    }

    private JSONArray ranking(Room room) {
        List<Player> list = new ArrayList<>(room.players.values());
        Collections.sort(list, new java.util.Comparator<Player>() {
            @Override
            public int compare(Player a, Player b) {
                if (a.score != b.score) return b.score - a.score;
                if (a.totalGuessMs != b.totalGuessMs) return Long.compare(a.totalGuessMs, b.totalGuessMs);
                return a.name.compareTo(b.name);
            }
        });
        JArr arr = new JArr();
        int rank = 1;
        for (Player p : list) {
            JObj o = new JObj();
            o.put("id", p.id);
            o.put("name", p.name);
            o.put("score", p.score);
            o.put("totalGuessMs", p.totalGuessMs);
            o.put("rank", rank++);
            arr.put(o);
        }
        return arr;
    }

    // ---------------- 流程 ----------------

    private boolean isCurrentHost(Room room, Ws ws) {
        return ws.isHost && room.hostSocket == ws;
    }

    private Player currentPlayer(Room room, Ws ws) {
        if (ws.playerId == null) return null;
        Player p = room.players.get(ws.playerId);
        return p != null && p.socket == ws ? p : null;
    }

    private void resetForNewGame(Room room) {
        for (Player p : room.players.values()) {
            p.score = 0;
            p.totalGuessMs = 0;
            p.guessed = false;
            p.wrongGuesses = 0;
            p.word = null;
            p.waiting = false;
        }
        room.usedWords.clear();
        room.round = 0;
        room.turnOrder.clear();
        room.turnIndex = -1;
        room.activePlayerId = null;
        room.turnStartedAt = 0;
        room.turnEndsAt = 0;
        room.lastResults = null;
        room.roundTheme = null;
    }

    private void startGame(Room room, Ws ws) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以开始游戏"); return; }
        if ("taboo".equals(room.game)) { startTaboo(room, ws); return; }
        if ("undercover".equals(room.game)) { startUndercover(room, ws); return; }
        if ("shuiyu".equals(room.game)) { startShuiyu(room, ws); return; }
        if ("dice".equals(room.game)) { startDiceGame(room, ws); return; }
        if ("zjh".equals(room.game)) { startZjhGame(room, ws); return; }
        if (!"lobby".equals(room.phase) && !"finished".equals(room.phase)) {
            error(ws, "BAD_PHASE", "现在不能开始游戏");
            return;
        }
        if (room.players.size() < MIN_PLAYERS) {
            error(ws, "NOT_ENOUGH_PLAYERS", "至少需要 2 名玩家才能开始");
            return;
        }
        if ("finished".equals(room.phase)) resetForNewGame(room);
        String err = startNextRound(room);
        if (err != null) { sendStartError(ws, room, err); return; }
        broadcast(room);
    }

    private void sendStartError(Ws ws, Room room, String code) {
        String theme = room.settings.theme;
        boolean randomTheme = theme == null || "random".equals(theme);
        int remaining = bank.remaining(randomTheme ? "random" : theme, room.usedWords);
        String label = "random".equals(theme)
                ? "全部主题"
                : ("random-category".equals(theme) ? "已经没有哪个类别能凑够一整轮了" : "「" + theme + "」");
        String msg = label + "只剩 " + remaining + " 个没用过的词，不够 " + room.players.size()
                + " 人这一轮用。换个主题、减少轮数，或让部分人先观战。";
        error(ws, code, msg);
    }

    private String startNextRound(Room room) {
        if (room.players.size() < MIN_PLAYERS) return "NOT_ENOUGH_PLAYERS";
        int next = room.round + 1;
        if (next > room.settings.rounds) return "NO_MORE_ROUNDS";

        List<Player> active = new ArrayList<>(room.players.values());
        WordBank.Pick picked = bank.pick(active.size(), room.usedWords, room.settings.theme);
        if (picked == null) return "WORDS_RUNNING_LOW";

        room.round = next;
        room.roundTheme = picked.theme;
        for (Player p : active) {
            p.waiting = false;
            p.guessed = false;
            p.wrongGuesses = 0;
            p.word = null;
        }

        List<WordBank.Word> words = new ArrayList<>(picked.words);
        Collections.shuffle(words, random);
        List<Player> players = new ArrayList<>(active);
        Collections.shuffle(players, random);
        for (int i = 0; i < players.size(); i++) {
            Player p = players.get(i);
            WordBank.Word w = words.get(i % words.size());
            p.word = w;
            room.usedWords.add(w.word);
        }

        room.turnOrder.clear();
        List<String> ids = new ArrayList<>();
        for (Player p : active) ids.add(p.id);
        Collections.shuffle(ids, random);
        room.turnOrder.addAll(ids);
        room.turnIndex = 0;
        room.activePlayerId = room.turnOrder.get(0);
        room.phase = "playing";
        room.lastResults = null;

        Player first = room.players.get(room.activePlayerId);
        long now = System.currentTimeMillis();
        int sec = turnSeconds(room);
        room.turnStartedAt = now;
        room.turnEndsAt = sec > 0 ? now + (first != null && first.connected ? sec * 1000L : RECONNECT_GRACE_MS) : 0;
        return null;
    }

    private void endRound(Room room) {
        if (!"playing".equals(room.phase)) return;
        room.phase = "roundEnd";
        room.activePlayerId = null;
        room.turnStartedAt = 0;
        room.turnEndsAt = 0;
        List<Result> results = new ArrayList<>();
        for (String id : room.turnOrder) {
            Player p = room.players.get(id);
            if (p == null) continue;
            Result r = new Result();
            r.id = p.id;
            r.name = p.name;
            r.word = p.word == null ? "—" : p.word.word;
            r.category = p.word == null ? null : p.word.category;
            r.guessed = p.guessed;
            r.wrongGuesses = p.wrongGuesses;
            r.score = p.score;
            results.add(r);
        }
        room.lastResults = results;
    }

    private void advanceTurn(Room room) {
        if (!"playing".equals(room.phase)) return;
        int next = room.turnIndex + 1;
        while (next < room.turnOrder.size() && !room.players.containsKey(room.turnOrder.get(next))) next++;
        if (next >= room.turnOrder.size()) {
            endRound(room);
            return;
        }
        room.turnIndex = next;
        room.activePlayerId = room.turnOrder.get(next);
        Player p = room.players.get(room.activePlayerId);
        long now = System.currentTimeMillis();
        int sec = turnSeconds(room);
        room.turnStartedAt = now;
        room.turnEndsAt = sec > 0 ? now + (p != null && p.connected ? sec * 1000L : RECONNECT_GRACE_MS) : 0;
    }

    private void nextRound(Room room, Ws ws) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以开始下一轮"); return; }
        if (!"roundEnd".equals(room.phase)) { error(ws, "BAD_PHASE", "现在不能开始下一轮"); return; }
        if (room.round >= room.settings.rounds) {
            room.phase = "finished";
            broadcast(room);
            return;
        }
        String err = startNextRound(room);
        if (err != null) { sendStartError(ws, room, err); return; }
        broadcast(room);
    }

    private void endRoundCmd(Room room, Ws ws) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以结束本轮"); return; }
        if (!"playing".equals(room.phase)) { error(ws, "BAD_PHASE", "现在不在游戏中"); return; }
        endRound(room);
        broadcast(room);
    }

    private void finishCmd(Room room, Ws ws) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以结束游戏"); return; }
        if ("headword".equals(room.game) && "playing".equals(room.phase)) endRound(room);
        if (!"playing".equals(room.phase) && !"roundEnd".equals(room.phase) && !"finished".equals(room.phase)) {
            error(ws, "BAD_PHASE", "现在不能结束游戏");
            return;
        }
        room.phase = "finished";
        room.activePlayerId = null;
        room.turnStartedAt = 0;
        room.turnEndsAt = 0;
        broadcast(room);
    }

    private void returnLobbyCmd(Room room, Ws ws) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以返回大厅"); return; }
        if (!"roundEnd".equals(room.phase) && !"finished".equals(room.phase) && !"lobby".equals(room.phase)) {
            error(ws, "BAD_PHASE", "请先结束本轮");
            return;
        }
        String game = room.game;
        resetForNewGame(room);
        room.game = game;
        room.phase = "lobby";
        broadcast(room);
    }

    private void syReorder(Room room, Ws ws, JSONObject msg) {
        if (room.sy == null || room.sy.reveal) { error(ws, "BAD_PHASE", "开牌后不能再挪牌"); return; }
        Player p = room.players.get(ws.playerId);
        if (p == null || p.syCards == null) { error(ws, "NOT_A_PLAYER", "你这一局没有牌"); return; }
        org.json.JSONArray order = msg.optJSONArray("order");
        if (order == null || order.length() != p.syCards.size()) { error(ws, "BAD_ORDER", "牌对不上"); return; }
        java.util.List<String> next = new java.util.ArrayList<>();
        java.util.List<String> left = new java.util.ArrayList<>(p.syCards);
        for (int i = 0; i < order.length(); i++) {
            String card = order.optString(i, "");
            int idx = left.indexOf(card);
            if (idx < 0) { error(ws, "BAD_ORDER", "牌对不上"); return; }
            left.remove(idx);
            next.add(card);
        }
        p.syCards = next;
        broadcast(room);
    }

    private void syOpen(Room room, Ws ws) {
        if (room.sy == null) { error(ws, "BAD_PHASE", "还没发牌"); return; }
        Player p = room.players.get(ws.playerId);
        boolean isBanker = p != null && p.id.equals(room.sy.bankerId);
        if (!isBanker && !isCurrentHost(room, ws)) { error(ws, "BANKER_ONLY", "只有庄家可以开牌"); return; }
        if (room.sy.reveal) { error(ws, "ALREADY_OPEN", "已经开牌了"); return; }
        room.sy.reveal = true;
        room.sy.phase = "finished";
        broadcast(room);
    }

    private void syPick(Room room, Ws ws, JSONObject msg) {
        if (room.sy == null || "finished".equals(room.sy.phase)) { error(ws, "BAD_PHASE", "现在不能选"); return; }
        Player p = room.players.get(ws.playerId);
        if (p == null || p.syCards == null) { error(ws, "NOT_A_PLAYER", "你这一局没有牌"); return; }
        if (p.id.equals(room.sy.bankerId)) { error(ws, "BANKER_NO_PICK", "庄家不用选亮牌方式"); return; }
        String mode = msg.optString("mode", "");
        if (!"zoushui".equals(mode) && !"an".equals(mode) && !"qiang".equals(mode)) {
            error(ws, "BAD_MODE", "只能选 走水 / 暗攻 / 强攻");
            return;
        }
        if (room.sy.picks.containsKey(p.id)) { error(ws, "PICK_LOCKED", "已经选过了，不能改"); return; }
        room.sy.picks.put(p.id, mode);
        broadcast(room);
    }

    private void updateSettings(Room room, Ws ws, JSONObject msg) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以修改设置"); return; }
        if (!"lobby".equals(room.phase) && !"finished".equals(room.phase)) {
            error(ws, "BAD_PHASE", "游戏进行中不能修改设置");
            return;
        }
        JSONObject input = msg.optJSONObject("settings");
        if (input == null) return;
        Settings next = room.settings.copy();

        if (input.has("secondsPerTurn")) {
            String v = input.optString("secondsPerTurn", "auto");
            if ("auto".equals(v) || "none".equals(v)) {
                next.secondsPerTurn = v;
            } else {
                try {
                    int n = Integer.parseInt(v);
                    if (n != 30 && n != 45 && n != 60 && n != 90 && n != 120) throw new NumberFormatException();
                    next.secondsPerTurn = String.valueOf(n);
                } catch (Exception e) {
                    error(ws, "BAD_SETTING", "每人时间只能是 自动/不计时/30/45/60/90/120 秒");
                    return;
                }
            }
        }
        if (input.has("rounds")) {
            int n = input.optInt("rounds", 2);
            if (n < 1 || n > 5) { error(ws, "BAD_SETTING", "轮数只能是 1–5 轮"); return; }
            next.rounds = n;
        }
        if (input.has("showCategory")) next.showCategory = input.optBoolean("showCategory", true);
        if (input.has("tabooLives")) {
            int n = input.optInt("tabooLives", 3);
            if (n < 2 || n > 5) { error(ws, "BAD_SETTING", "生命数只能是 2–5"); return; }
            next.tabooLives = n;
        }
        if (input.has("ucCount")) {
            int n = input.optInt("ucCount", 0);
            if (n < 0 || n > 2) { error(ws, "BAD_SETTING", "卧底数量只能是 自动/1/2"); return; }
            next.ucCount = n;
        }
        if (input.has("zjhA23")) next.zjhA23 = input.optBoolean("zjhA23", true);
        if (input.has("syHand")) {
            int n = input.optInt("syHand", 4);
            if (n < 2 || n > 5) { error(ws, "BAD_SETTING", "每人牌数只能是 2–5 张"); return; }
            next.syHand = n;
        }
        if (input.has("diceCount")) {
            int n = input.optInt("diceCount", 5);
            if (n < 3 || n > 6) { error(ws, "BAD_SETTING", "骰子颗数只能是 3–6"); return; }
            next.diceCount = n;
        }
        if (input.has("diceRerolls")) {
            int n = input.optInt("diceRerolls", 5);
            if (n < 0 || n > 5) { error(ws, "BAD_SETTING", "重摇次数只能是 0–5"); return; }
            next.diceRerolls = n;
        }
        if (input.has("theme")) {
            String t = input.optString("theme", "random");
            if (!"random".equals(t) && !"random-category".equals(t) && !bank.getThemes().contains(t)) {
                error(ws, "BAD_SETTING", "没有这个主题");
                return;
            }
            next.theme = t;
        }
        room.settings = next;
        broadcast(room);
    }

    private void renamePlayer(Room room, Ws ws, JSONObject msg) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以改名"); return; }
        Player target = room.players.get(msg.optString("playerId", ""));
        if (target == null) { error(ws, "PLAYER_NOT_FOUND", "找不到这名玩家"); return; }
        String name = normalizeName(msg.optString("name", ""));
        if (!validName(name)) { error(ws, "NAME_INVALID", "昵称需要 1–12 个字"); return; }
        if (nameTaken(room, name) && !WordBank.normalize(name).equals(WordBank.normalize(target.name))) {
            error(ws, "NAME_TAKEN", "这个名字已经有人用了");
            return;
        }
        target.name = name;
        broadcast(room);
    }

    private void kick(Room room, Ws ws, JSONObject msg) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以移除玩家"); return; }
        Player target = room.players.get(msg.optString("playerId", ""));
        if (target == null) { error(ws, "PLAYER_NOT_FOUND", "找不到这名玩家"); return; }
        if (target.id.equals(room.hostPlayerId)) { error(ws, "CANNOT_KICK_HOST", "房主不能移除自己"); return; }
        boolean wasActive = "playing".equals(room.phase) && target.id.equals(room.activePlayerId);
        if (target.socket != null) {
            JObj o = new JObj();
            o.put("type", "kicked");
            o.put("message", "你已被房主移出房间");
            target.socket.send(o.toString());
            Ws s = target.socket;
            target.socket = null;
            room.sockets.remove(s);
            s.close(4000, "kicked");
        }
        room.players.remove(target.id);
        room.wants.remove(target.id);
        if (wasActive) advanceTurn(room);
        broadcast(room);
    }

    private void skipTurn(Room room, Ws ws) {
        if (!"playing".equals(room.phase)) { error(ws, "BAD_PHASE", "现在不在游戏中"); return; }
        boolean hostOk = isCurrentHost(room, ws);
        Player p = currentPlayer(room, ws);
        boolean playerOk = p != null && p.id.equals(room.activePlayerId);
        if (!hostOk && !playerOk) { error(ws, "NOT_YOUR_TURN", "现在还不能跳过"); return; }
        advanceTurn(room);
        broadcast(room);
    }

    private void submitGuess(Room room, Ws ws, JSONObject msg) {
        if (!"playing".equals(room.phase)) { error(ws, "BAD_PHASE", "现在不在游戏中"); return; }
        Player player = currentPlayer(room, ws);
        if (player == null) { error(ws, "NOT_A_PLAYER", "只有当前玩家可以猜词"); return; }
        if (player.waiting) { error(ws, "WAITING", "你将在下一轮开始参与"); return; }
        if (!player.id.equals(room.activePlayerId)) { error(ws, "NOT_YOUR_TURN", "还没轮到你"); return; }
        if (player.guessed) { error(ws, "ALREADY_GUESSED", "你已经猜对了"); return; }
        if (room.turnEndsAt > 0 && System.currentTimeMillis() > room.turnEndsAt) {
            advanceTurn(room);
            broadcast(room);
            error(ws, "TIME_UP", "时间到了");
            return;
        }
        String guess = WordBank.normalize(msg.optString("guess", ""));
        if (guess.isEmpty()) { error(ws, "EMPTY_GUESS", "先输入你猜的词"); return; }
        if (player.word == null) { error(ws, "NO_WORD", "这一轮你还没有词"); return; }

        boolean correct = guess.equals(player.word.normWord) || player.word.normAliases.contains(guess);
        JObj out = new JObj();
        out.put("type", "guess_result");
        out.put("correct", correct);

        if (correct) {
            player.guessed = true;
            player.score += 1;
            if (room.turnStartedAt > 0) player.totalGuessMs += Math.max(0, System.currentTimeMillis() - room.turnStartedAt);
            out.put("word", player.word.word);
            out.put("remaining", 0);
            out.put("ended", false);
            out.put("message", "猜对了！答案是「" + player.word.word + "」");
            send(ws, out);
            advanceTurn(room);
            broadcast(room);
            return;
        }

        player.wrongGuesses += 1;
        int remaining = Math.max(0, WRONG_LIMIT - player.wrongGuesses);
        out.put("word", JSONObject.NULL);
        out.put("remaining", remaining);
        if (remaining == 0) {
            out.put("ended", true);
            out.put("message", "猜错 " + WRONG_LIMIT + " 次，你的本轮机会用完了");
            send(ws, out);
            advanceTurn(room);
            broadcast(room);
        } else {
            out.put("ended", false);
            out.put("message", "不对，还可以猜 " + remaining + " 次");
            send(ws, out);
            broadcast(room);
        }
    }

    // ---------------- 合集：两款新游戏 ----------------

    private static final String[] ALL_GAMES = {"headword", "taboo", "undercover", "shuiyu", "dice", "zjh"};

    private static boolean isKnownGame(String id) {
        for (String g : ALL_GAMES) if (g.equals(id)) return true;
        return false;
    }

    private static String gameName(String id) {
        if ("taboo".equals(id)) return "害你在心口难开";
        if ("undercover".equals(id)) return "谁是卧底";
        if ("shuiyu".equals(id)) return "水鱼";
        if ("dice".equals(id)) return "大话骰";
        return "头顶词";
    }

    private void resetAll(Room room) {
        for (Player p : room.players.values()) {
            p.score = 0;
            p.guessed = false;
            p.wrongGuesses = 0;
            p.word = null;
            p.waiting = false;
            p.lives = 0;
            p.out = false;
            p.accusedCount = 0;
            p.hitCount = 0;
            p.lastAccuser = null;
            p.tabooCard = null;
            p.syCards = null;
            p.ucWord = null;
            p.ucUndercover = false;
            p.alive = true;
            p.votedFor = null;
        }
        room.round = 0;
        room.taboo = null;
        room.uc = null;
        room.sy = null;
        room.dice = null;
        room.zjh = null;
        room.usedWords.clear();
        room.turnOrder.clear();
        room.turnIndex = -1;
        room.activePlayerId = null;
        room.turnStartedAt = 0;
        room.turnEndsAt = 0;
        room.lastResults = null;
        room.roundTheme = null;
    }

    private void wantGame(Room room, Ws ws, JSONObject msg) {
        Player player = room.players.get(ws.playerId);
        if (player == null) { error(ws, "NOT_A_PLAYER", "只有房间里的玩家可以选"); return; }
        if ("playing".equals(room.phase)) { error(ws, "BAD_PHASE", "游戏进行中，等这局结束再选"); return; }
        String g = msg.optString("game", "");
        if (!g.isEmpty() && !isKnownGame(g)) {
            error(ws, "BAD_GAME", "没有这个游戏");
            return;
        }
        if (g.isEmpty() || g.equals(room.wants.get(player.id))) {
            room.wants.remove(player.id);
        } else {
            room.wants.put(player.id, g);
        }
        broadcast(room);
    }

    private void switchGame(Room room, Ws ws, JSONObject msg) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以换游戏"); return; }
        if ("playing".equals(room.phase)) { error(ws, "BAD_PHASE", "游戏进行中不能换，先结束本局"); return; }
        String g = msg.optString("game", "");
        if (!isKnownGame(g)) {
            error(ws, "BAD_GAME", "没有这个游戏");
            return;
        }
        room.game = g;
        resetAll(room);
        room.phase = "lobby";
        broadcast(room);
    }

    private String drawTabooCard(Room room) {
        Set<String> used = new HashSet<String>();
        for (Player p : room.players.values()) if (p.tabooCard != null) used.add(p.tabooCard);
        List<String> pool = new ArrayList<String>();
        for (String c : deck.taboo) if (!used.contains(c)) pool.add(c);
        if (pool.isEmpty()) pool.addAll(deck.taboo);
        if (pool.isEmpty()) return "不能说“我”";
        return pool.get(random.nextInt(pool.size()));
    }

    private void startTaboo(Room room, Ws ws) {
        List<Player> players = new ArrayList<Player>(room.players.values());
        if (players.size() < 2) { error(ws, "NOT_ENOUGH_PLAYERS", "至少 2 人才能玩"); return; }
        room.phase = "playing";
        TabooState t = new TabooState();
        t.lives = room.settings.tabooLives > 0 ? room.settings.tabooLives : 3;
        room.taboo = t;
        List<String> deckList = new ArrayList<String>(deck.taboo);
        Collections.shuffle(deckList, random);
        for (int i = 0; i < players.size(); i++) {
            Player p = players.get(i);
            p.lives = t.lives;
            p.out = false;
            p.waiting = false;
            p.tabooCard = deckList.isEmpty() ? "不能说“我”" : deckList.get(i % deckList.size());
        }
        broadcast(room);
    }

    private void tabooAccuse(Room room, Ws ws, JSONObject msg) {
        if (!"playing".equals(room.phase) || room.taboo == null) { error(ws, "BAD_PHASE", "现在不在游戏中"); return; }
        Player accuser = room.players.get(ws.playerId);
        if (accuser == null) { error(ws, "NOT_A_PLAYER", "你不在这个房间"); return; }
        Player target = room.players.get(msg.optString("targetId", ""));
        if (target == null) { error(ws, "PLAYER_NOT_FOUND", "找不到这名玩家"); return; }
        if (target.id.equals(accuser.id)) { error(ws, "BAD_TARGET", "不能举报自己"); return; }
        if (target.out) { error(ws, "ALREADY_OUT", "他已经出局了"); return; }
        room.taboo.pendingAccuser = accuser.id;
        room.taboo.pendingTarget = target.id;
        if (target.socket != null) {
            JObj o = new JObj();
            o.put("type", "taboo_prompt");
            o.put("fromName", accuser.name);
            o.put("card", target.tabooCard);
            target.socket.send(o.toString());
        }
        broadcast(room);
    }

    private void tabooJudge(Room room, Ws ws, JSONObject msg) {
        if (room.taboo == null || room.taboo.pendingTarget == null) {
            error(ws, "NO_PENDING", "没有待处理的指认");
            return;
        }
        if (!room.taboo.pendingTarget.equals(ws.playerId)) {
            error(ws, "NOT_TARGET", "这条指认不是针对你的");
            return;
        }
        Player accuser = room.taboo.pendingAccuser == null ? null : room.players.get(room.taboo.pendingAccuser);
        Player target = room.players.get(room.taboo.pendingTarget);
        room.taboo.pendingAccuser = null;
        room.taboo.pendingTarget = null;
        if (target == null) { broadcast(room); return; }
        target.accusedCount += 1;
        target.lastAccuser = accuser == null ? null : accuser.name;
        if (msg.optBoolean("agree", false)) {
            target.lives = Math.max(0, target.lives - 1);
            target.hitCount += 1;
            room.taboo.log.add(new String[]{target.name, target.tabooCard, String.valueOf(target.lives),
                    accuser == null ? "" : accuser.name});
            if (target.lives <= 0) target.out = true;
            else target.tabooCard = drawTabooCard(room);
        }
        broadcast(room);

        List<Player> alive = new ArrayList<Player>();
        for (Player p : room.players.values()) if (!p.out) alive.add(p);
        if (alive.size() <= 1) {
            room.phase = "finished";
            room.taboo.winner = alive.isEmpty() ? null : alive.get(0).name;
            broadcast(room);
        }
    }

    private void tabooReset(Room room, Ws ws) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以重开"); return; }
        for (Player p : room.players.values()) {
            p.out = false;
            p.lives = 0;
            p.accusedCount = 0;
            p.hitCount = 0;
            p.lastAccuser = null;
            p.tabooCard = null;
        }
        room.taboo = null;
        startTaboo(room, ws);
    }

    private void startUndercover(Room room, Ws ws) {
        List<Player> players = new ArrayList<Player>(room.players.values());
        if (players.size() < 2) { error(ws, "NOT_ENOUGH_PLAYERS", "至少 2 人才能玩"); return; }
        if (deck.undercover.isEmpty()) { error(ws, "NO_PAIRS", "词对数据缺失"); return; }
        String[] pair = deck.undercover.get(random.nextInt(deck.undercover.size()));
        boolean flip = random.nextBoolean();
        String civ = flip ? pair[1] : pair[0];
        String und = flip ? pair[0] : pair[1];
        int wanted = room.settings.ucCount;
        int ucCount = wanted > 0 ? wanted : (players.size() >= 7 ? 2 : 1);
        if (ucCount > players.size() - 1) ucCount = players.size() - 1;
        if (ucCount < 1) ucCount = 1;

        List<String> ids = new ArrayList<String>();
        for (Player p : players) ids.add(p.id);
        Collections.shuffle(ids, random);
        Set<String> ucIds = new HashSet<String>(ids.subList(0, ucCount));

        for (Player p : players) {
            p.ucUndercover = ucIds.contains(p.id);
            p.ucWord = p.ucUndercover ? und : civ;
            p.alive = true;
            p.votedFor = null;
            p.waiting = false;
            p.score = 0;
        }

        UcState u = new UcState();
        u.civilianWord = civ;
        u.undercoverWord = und;
        u.round = 1;
        u.phase = "describe";
        u.order.addAll(ids);
        u.speakerIndex = 0;
        room.uc = u;
        room.phase = "playing";
        broadcast(room);
    }

    private List<String> aliveIds(Room room) {
        List<String> out = new ArrayList<String>();
        for (Player p : room.players.values()) if (p.alive) out.add(p.id);
        return out;
    }

    private void ucNext(Room room, Ws ws) {
        if (!"playing".equals(room.phase) || room.uc == null) { error(ws, "BAD_PHASE", "现在不在游戏中"); return; }
        UcState u = room.uc;
        String speaker = u.speakerIndex < u.order.size() ? u.order.get(u.speakerIndex) : null;
        boolean isSpeaker = ws.playerId != null && ws.playerId.equals(speaker);
        if (!isCurrentHost(room, ws) && !isSpeaker) { error(ws, "NOT_YOUR_TURN", "还没轮到你"); return; }

        u.speakerIndex += 1;
        Iterator<String> it = u.order.iterator();
        while (it.hasNext()) {
            Player p = room.players.get(it.next());
            if (p == null || !p.alive) it.remove();
        }
        if (u.speakerIndex >= u.order.size()) {
            u.phase = "vote";
            u.votes.clear();
            for (Player p : room.players.values()) p.votedFor = null;
        }
        broadcast(room);
    }

    private void ucVote(Room room, Ws ws, JSONObject msg) {
        if (!"playing".equals(room.phase) || room.uc == null) { error(ws, "BAD_PHASE", "现在不在游戏中"); return; }
        UcState u = room.uc;
        if (!"vote".equals(u.phase)) { error(ws, "BAD_PHASE", "现在不是投票时间"); return; }
        Player voter = room.players.get(ws.playerId);
        if (voter == null || !voter.alive) { error(ws, "NOT_A_PLAYER", "你不在投票范围内"); return; }
        Player target = room.players.get(msg.optString("targetId", ""));
        if (target == null || !target.alive) { error(ws, "BAD_TARGET", "这个人不能投"); return; }
        if (target.id.equals(voter.id)) { error(ws, "BAD_TARGET", "不能投自己"); return; }
        voter.votedFor = target.id;
        u.votes.put(voter.id, target.id);
        List<String> alive = aliveIds(room);
        int voted = 0;
        for (String id : alive) if (u.votes.containsKey(id)) voted++;
        broadcast(room);
        if (voted >= alive.size()) tallyVotes(room);
    }

    private void ucTally(Room room, Ws ws) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以提前计票"); return; }
        if (room.uc == null || !"vote".equals(room.uc.phase)) { error(ws, "BAD_PHASE", "现在不是投票时间"); return; }
        tallyVotes(room);
    }

    private void tallyVotes(Room room) {
        UcState u = room.uc;
        List<String> alive = aliveIds(room);
        Map<String, Integer> counts = new LinkedHashMap<String, Integer>();
        for (String id : alive) {
            Player p = room.players.get(id);
            String t = p == null ? null : p.votedFor;
            if (t == null) continue;
            Integer n = counts.get(t);
            counts.put(t, n == null ? 1 : n + 1);
        }
        int max = 0;
        List<String> top = new ArrayList<String>();
        for (Map.Entry<String, Integer> e : counts.entrySet()) {
            if (e.getValue() > max) { max = e.getValue(); top.clear(); top.add(e.getKey()); }
            else if (e.getValue() == max) top.add(e.getKey());
        }

        u.phase = "result";
        u.votes.clear();
        for (Player p : room.players.values()) p.votedFor = null;
        u.lastTie = false;
        u.eliminatedName = null;
        u.tiedNames.clear();

        if (top.size() != 1) {
            u.lastTie = true;
            if (alive.size() <= 2) {
                u.winner = "卧底";
                room.phase = "finished";
            }
            for (String id : top) {
                Player p = room.players.get(id);
                if (p != null) u.tiedNames.add(p.name);
            }
            broadcast(room);
            return;
        }

        Player out = room.players.get(top.get(0));
        out.alive = false;
        u.eliminatedName = out.name;
        u.eliminatedWasUc = out.ucUndercover;
        checkUcEnd(room);
        broadcast(room);
    }

    private void checkUcEnd(Room room) {
        UcState u = room.uc;
        int ucAlive = 0;
        int total = 0;
        for (Player p : room.players.values()) {
            if (!p.alive) continue;
            total++;
            if (p.ucUndercover) ucAlive++;
        }
        int civAlive = total - ucAlive;
        if (ucAlive == 0) {
            u.winner = "平民阵营";
            room.phase = "finished";
        } else if (ucAlive >= civAlive) {
            u.winner = "卧底";
            room.phase = "finished";
        }
    }

    private void ucNextRound(Room room, Ws ws) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以继续"); return; }
        UcState u = room.uc;
        if (u == null) { error(ws, "BAD_PHASE", "现在不在游戏中"); return; }
        if (u.winner != null) { resetAll(room); broadcast(room); return; }
        u.round += 1;
        u.phase = "describe";
        u.speakerIndex = 0;
        u.order.clear();
        List<String> ids = aliveIds(room);
        Collections.shuffle(ids, random);
        u.order.addAll(ids);
        u.votes.clear();
        u.lastTie = false;
        u.eliminatedName = null;
        u.tiedNames.clear();
        broadcast(room);
    }

    // ---------------- 水鱼 ----------------

    private static final String[] SUITS = {"S", "H", "D", "C"};
    private static final String[] RANKS = {"A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"};

    private List<String> buildDeck() {
        List<String> deck = new ArrayList<String>();
        for (String suit : SUITS) {
            for (String rank : RANKS) deck.add(suit + rank);
        }
        Collections.shuffle(deck, random);
        return deck;
    }

    private void startShuiyu(Room room, Ws ws) {
        List<Player> players = new ArrayList<Player>(room.players.values());
        if (players.size() < 2) { error(ws, "NOT_ENOUGH_PLAYERS", "至少 2 人才能发牌"); return; }
        int handSize = room.settings.syHand > 0 ? room.settings.syHand : 4;
        if (players.size() * handSize > 52) { error(ws, "TOO_MANY_PLAYERS", "人太多，一副牌不够发"); return; }

        String bankerId = room.sy == null ? null : room.sy.bankerId;
        if (bankerId == null || !room.players.containsKey(bankerId)) {
            bankerId = room.hostPlayerId != null && room.players.containsKey(room.hostPlayerId)
                    ? room.hostPlayerId : players.get(0).id;
        }
        List<String> deck = buildDeck();
        int cursor = 0;
        for (Player p : players) {
            p.syCards = new ArrayList<String>(deck.subList(cursor, cursor + handSize));
            cursor += handSize;
            p.waiting = false;
        }
        SyState sy = new SyState();
        sy.phase = "playing";
        sy.bankerId = bankerId;
        sy.handSize = handSize;
        sy.round = (room.sy == null ? 0 : room.sy.round) + 1;
        sy.picks = new java.util.LinkedHashMap<>();
        sy.total = 52;
        sy.remaining = 52 - handSize * players.size();
        sy.dealtAt = System.currentTimeMillis();
        room.sy = sy;
        room.phase = "playing";
        broadcast(room);
    }

    private void syDeal(Room room, Ws ws) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以发牌"); return; }
        startShuiyu(room, ws);
    }

    private void syBanker(Room room, Ws ws, JSONObject msg) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以指定庄家"); return; }
        Player target = room.players.get(msg.optString("playerId", ""));
        if (target == null) { error(ws, "PLAYER_NOT_FOUND", "找不到这名玩家"); return; }
        if (room.sy == null) {
            SyState sy = new SyState();
            sy.phase = "playing";
            sy.bankerId = target.id;
            sy.handSize = room.settings.syHand > 0 ? room.settings.syHand : 4;
            sy.round = 1;
            room.sy = sy;
        } else {
            room.sy.bankerId = target.id;
        }
        if ("lobby".equals(room.phase)) room.phase = "playing";
        broadcast(room);
    }

    // ---------------- 大话骰 ----------------

    private int[] rollDice(int count) {
        int[] out = new int[count];
        for (int i = 0; i < count; i++) out[i] = 1 + random.nextInt(6);
        return out;
    }

    private void startDiceGame(Room room, Ws ws) {
        List<Player> players = new ArrayList<Player>(room.players.values());
        if (players.size() < 2) { error(ws, "NOT_ENOUGH_PLAYERS", "至少 2 人才能玩"); return; }
        int count = room.settings.diceCount > 0 ? room.settings.diceCount : 5;

        DiceState d = new DiceState();
        d.phase = "playing";
        d.count = count;
        d.round = (room.dice == null ? 0 : room.dice.round) + 1;
        int rerollLimit = room.settings.diceRerolls >= 0 ? room.settings.diceRerolls : 5;
        d.rerollLimit = rerollLimit;
        for (Player p : players) {
            d.dice.put(p.id, rollDice(count));
            d.rerolls.put(p.id, rerollLimit);
            d.order.add(p.id);
            p.waiting = false;
        }
        Collections.shuffle(d.order, random);
        d.turnIndex = 0;
        d.turnPlayerId = d.order.get(0);
        room.dice = d;
        room.phase = "playing";
        broadcast(room);
    }

    private int minFor(String mode, int n) {
        if ("one".equals(mode)) return n;
        if ("pure".equals(mode)) return n >= 3 ? n + 1 : n;
        return n >= 3 ? n + 2 : n + 1;
    }

    private String checkBid(DiceState d, String mode, int count, int face) {
        int n = d.order.size();
        if ("one".equals(mode) && face != 1) return "叫 1 的时候点数必须是 1";
        if (!"one".equals(mode) && face == 1) return "要叫 1 请用「叫 1」";
        if (count < 1 || count > 99) return "个数不对";
        if (!d.hasBid) {
            if (count < minFor(mode, n)) {
                return "起步至少要 " + minFor(mode, n) + " 个（"
                        + ("one".equals(mode) ? "叫 1" : "pure".equals(mode) ? "斋" : "飞") + "）";
            }
            return null;
        }
        if ("one".equals(d.bidMode)) {
            if (count <= d.bidCount) {
                return "叫了 " + d.bidCount + " 个 1 之后，个数要比它多（至少 " + (d.bidCount + 1) + " 个）";
            }
            return null;
        }
        if ("one".equals(mode)) return "已经叫过点数了，不能再改叫 1";
        if (mode.equals(d.bidMode)) {
            if (count > d.bidCount) return null;
            if (count == d.bidCount && face > d.bidFace) return null;
            return "个数要变多，或个数相同点数变大";
        }
        if ("pure".equals(d.bidMode) && "fly".equals(mode)) {
            if (count >= d.bidCount * 2) return null;
            return "斋转飞个数要翻倍，至少 " + (d.bidCount * 2) + " 个";
        }
        if ("fly".equals(d.bidMode) && "pure".equals(mode)) {
            if (count >= d.bidCount - 2 && count >= minFor("pure", n)
                    && (count > d.bidCount - 2 || face >= d.bidFace)) return null;
            return "飞转斋最多退两个，至少 " + Math.max(minFor("pure", n), d.bidCount - 2) + " 个";
        }
        return "这个叫法不合规则";
    }

    private void diceStartCmd(Room room, Ws ws) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以开始"); return; }
        startDiceGame(room, ws);
    }

    private void diceBidDisabled(Room room, Ws ws) {
        error(ws, "BID_DISABLED", "叫点改成线下自己喊，用「开 / 劈」结算就行");
    }

    private void diceBid(Room room, Ws ws, JSONObject msg) {
        DiceState d = room.dice;
        if (d == null || !"bidding".equals(d.phase)) { error(ws, "BAD_PHASE", "现在不能叫点"); return; }
        if (ws.playerId == null || !ws.playerId.equals(d.turnPlayerId)) { error(ws, "NOT_YOUR_TURN", "还没轮到你"); return; }
        int count = msg.optInt("count", 0);
        int face = msg.optInt("face", 0);
        String mode = msg.optString("mode", "");
        if (!"one".equals(mode) && !"pure".equals(mode) && !"fly".equals(mode)) {
            mode = face == 1 ? "one" : (msg.optBoolean("pure", false) ? "pure" : "fly");
        }
        String bad = checkBid(d, mode, count, face);
        if (bad != null) { error(ws, "BAD_BID", bad); return; }

        d.hasBid = true;
        d.bidPlayerId = ws.playerId;
        d.bidCount = count;
        d.bidFace = face;
        d.bidMode = mode;
        d.bidPure = "pure".equals(mode);
        Player p = room.players.get(ws.playerId);
        d.history.add(new String[]{p == null ? "" : p.name, String.valueOf(count), String.valueOf(face), "pure".equals(mode) ? "1" : "0", "bid", mode});
        d.turnIndex = (d.turnIndex + 1) % d.order.size();
        d.turnPlayerId = d.order.get(d.turnIndex);
        broadcast(room);
    }

    private int countFace(Room room, int face, boolean pure) {
        int total = 0;
        for (int[] list : room.dice.dice.values()) {
            for (int v : list) {
                if (v == face) total++;
                else if (!pure && face != 1 && v == 1) total++;
            }
        }
        return total;
    }

    private void diceReroll(Room room, Ws ws) {
        DiceState d = room.dice;
        if (d == null || !"playing".equals(d.phase)) { error(ws, "BAD_PHASE", "现在不能重摇"); return; }
        String id = ws.playerId;
        if (id == null || !d.dice.containsKey(id)) { error(ws, "NOT_A_PLAYER", "你不在这一局里"); return; }
        if (!"playing".equals(d.phase)) { error(ws, "REROLL_CLOSED", "这局已经开了，不能再摇"); return; }
        Integer left = d.rerolls.get(id);
        if (left == null || left <= 0) { error(ws, "NO_REROLL", "重摇次数用完了"); return; }
        d.rerolls.put(id, left - 1);
        d.dice.put(id, rollDice(d.count));
        Player p = room.players.get(id);
        if (p != null) {
            if (!d.rerolledBy.contains(p.name)) d.rerolledBy.add(p.name);
            d.history.add(new String[]{p.name, "0", "0", "0", "reroll"});
        }
        broadcast(room);
    }

    private void diceOpen(Room room, Ws ws, JSONObject msg) {
        DiceState d = room.dice;
        if (d == null || !"playing".equals(d.phase)) { error(ws, "BAD_PHASE", "现在不能开"); return; }
        Player opener = room.players.get(ws.playerId);
        if (opener == null) { error(ws, "NOT_A_PLAYER", "你不在这一局里"); return; }
        Player target = room.players.get(msg == null ? "" : msg.optString("targetId", ""));
        if (target == null || !d.dice.containsKey(target.id)) { error(ws, "BAD_TARGET", "要开谁？先选一个人"); return; }
        if (target.id.equals(opener.id)) { error(ws, "CANNOT_OPEN_SELF", "不能开自己"); return; }

        String kind = msg != null && "pi".equals(msg.optString("kind", "")) ? "pi" : "open";
        int face = msg == null ? 0 : msg.optInt("face", 0);
        if (face >= 1 && face <= 6) {
            d.openFace = face;
            d.pureCount = countFace(room, face, true);
            d.flyCount = countFace(room, face, false);
        } else {
            d.openFace = 0;
            d.pureCount = -1;
            d.flyCount = -1;
        }
        d.phase = "opened";
        d.reveal = true;
        d.openerId = opener.id;
        d.targetId = target.id;
        d.openKind = kind;
        d.multiplier = "pi".equals(kind) ? 2 : 1;
        room.phase = "finished";
        broadcast(room);
    }

    private void diceNext(Room room, Ws ws) {
        if (!isCurrentHost(room, ws)) { error(ws, "HOST_ONLY", "只有房主可以开下一局"); return; }
        startDiceGame(room, ws);
    }

    // ---------------- 定时 ----------------

    public void tick() {
        long now = System.currentTimeMillis();
        for (Room room : new ArrayList<>(rooms.values())) {
            synchronized (room) {
                if ("playing".equals(room.phase) && room.turnEndsAt > 0 && now >= room.turnEndsAt) {
                    advanceTurn(room);
                    broadcast(room);
                }
            }
        }
    }

    public void cleanup() {
        long now = System.currentTimeMillis();
        Iterator<Map.Entry<String, Room>> it = rooms.entrySet().iterator();
        while (it.hasNext()) {
            Room room = it.next().getValue();
            if (room.sockets.isEmpty() && now - room.lastActivity > ROOM_IDLE_MS) it.remove();
        }
    }
}
