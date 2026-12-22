package com.dsh.toudingci;

import android.content.Context;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Random;
import java.util.Set;

/** 词库：加载 assets/data/words.txt，按人数和主题抽词。 */
public class WordBank {

    public static class Word {
        public final String word;
        public final String category;
        public final String group;
        public final int level;
        public final List<String> aliases;
        public final String normWord;
        public final List<String> normAliases;

        Word(String word, String category, int level, String group, List<String> aliases) {
            this.word = word;
            this.category = category;
            this.level = level;
            this.group = group;
            this.aliases = aliases;
            this.normWord = normalize(word);
            this.normAliases = new ArrayList<>();
            for (String a : aliases) normAliases.add(normalize(a));
        }
    }

    public static class Pick {
        public final List<Word> words;
        public final String theme;
        Pick(List<Word> words, String theme) { this.words = words; this.theme = theme; }
    }

    private final List<Word> all = new ArrayList<>();
    private final List<String> themes = new ArrayList<>();
    private final Map<String, Integer> themeCounts = new LinkedHashMap<>();
    private final Random random = new Random();

    public WordBank(Context ctx) throws IOException {
        this(ctx.getAssets().open("data/words.txt"));
    }

    public WordBank(InputStream input) throws IOException {
        InputStream raw = input;
        BufferedReader br = new BufferedReader(new InputStreamReader(raw, "UTF-8"));
        Set<String> seen = new HashSet<>();
        String line;
        while ((line = br.readLine()) != null) {
            line = line.trim();
            if (line.isEmpty() || line.startsWith("#")) continue;
            String[] p = line.split("\\|", -1);
            String word = p.length > 0 ? p[0].trim() : "";
            String category = p.length > 1 ? p[1].trim() : "";
            if (word.isEmpty() || category.isEmpty()) continue;
            if (!seen.add(word)) continue;
            int level = 1;
            if (p.length > 2) {
                try { level = Integer.parseInt(p[2].trim()); } catch (Exception ignored) { }
            }
            String group = p.length > 3 ? p[3].trim() : "";
            List<String> aliases = new ArrayList<>();
            if (p.length > 4) {
                for (String a : p[4].split(",")) {
                    String t = a.trim();
                    if (!t.isEmpty()) aliases.add(t);
                }
            }
            all.add(new Word(word, category, level, group, aliases));
            themeCounts.put(category, themeCounts.containsKey(category) ? themeCounts.get(category) + 1 : 1);
        }
        br.close();
        themes.addAll(themeCounts.keySet());
    }

    public List<String> getThemes() { return themes; }

    public Map<String, Integer> getThemeCounts() { return themeCounts; }

    public int size() { return all.size(); }

    public int remaining(String theme, Set<String> used) {
        int n = 0;
        for (Word w : all) {
            if (used.contains(w.word)) continue;
            if (theme != null && !theme.equals("random") && !w.category.equals(theme)) continue;
            n++;
        }
        return n;
    }

    public static String normalize(String s) {
        String v = s == null ? "" : s;
        v = Normalizer.normalize(v, Normalizer.Form.NFKC).toLowerCase(Locale.ROOT);
        return v.replaceAll("[\\s，。！？、,.!?;；:：\"'“”‘’（）()\\[\\]{}]", "");
    }

    private List<Word> filtered(Set<String> used, String theme) {
        List<Word> out = new ArrayList<>();
        boolean randomTheme = theme == null || theme.equals("random");
        for (Word w : all) {
            if (used.contains(w.word)) continue;
            if (!randomTheme && !w.category.equals(theme)) continue;
            out.add(w);
        }
        return out;
    }

    private List<Word> byLevels(List<Word> pool, Set<Integer> levels) {
        List<Word> out = new ArrayList<>();
        for (Word w : pool) if (levels.contains(w.level)) out.add(w);
        return out;
    }

    private List<Word> tryPick(List<Word> pool, int count, int maxPerCat, boolean enforceGroup) {
        for (int attempt = 0; attempt < 200; attempt++) {
            List<Word> shuffled = new ArrayList<>(pool);
            Collections.shuffle(shuffled, random);
            Map<String, Integer> catCount = new LinkedHashMap<>();
            Set<String> groups = new HashSet<>();
            List<Word> selected = new ArrayList<>();
            for (Word w : shuffled) {
                if (selected.size() >= count) break;
                int cc = catCount.containsKey(w.category) ? catCount.get(w.category) : 0;
                if (cc >= maxPerCat) continue;
                if (enforceGroup && !w.group.isEmpty() && groups.contains(w.group)) continue;
                selected.add(w);
                catCount.put(w.category, cc + 1);
                if (!w.group.isEmpty()) groups.add(w.group);
            }
            if (selected.size() == count) return selected;
        }
        return null;
    }

    public Pick pickRandomCategory(int count, Set<String> used) {
        List<Word> available = filtered(used, "random");
        List<String> cats = new ArrayList<>();
        for (Word w : all) {
            String c = w.category;
            if (cats.contains(c)) continue;
            int n = 0;
            for (Word x : available) if (x.category.equals(c)) n++;
            if (n >= count) cats.add(c);
        }
        if (cats.isEmpty()) return null;
        String cat = cats.get(random.nextInt(cats.size()));
        List<Word> pool = new ArrayList<>();
        for (Word w : available) if (w.category.equals(cat)) pool.add(w);
        for (boolean enforce : new boolean[]{true, false}) {
            List<Word> found = tryPick(pool, count, Integer.MAX_VALUE, enforce);
            if (found != null) return new Pick(found, cat);
        }
        List<Word> p = new ArrayList<>(pool);
        Collections.shuffle(p, random);
        return new Pick(new ArrayList<>(p.subList(0, count)), cat);
    }

    public Pick pick(int count, Set<String> used, String theme) {
        if ("random-category".equals(theme)) return pickRandomCategory(count, used);

        List<Word> available = filtered(used, theme);
        if (available.size() < count) return null;
        boolean randomTheme = theme == null || theme.equals("random");
        String fixedTheme = randomTheme ? null : theme;

        if (!randomTheme) {
            for (boolean enforce : new boolean[]{true, false}) {
                List<Word> found = tryPick(available, count, Integer.MAX_VALUE, enforce);
                if (found != null) return new Pick(found, fixedTheme);
            }
            List<Word> p = new ArrayList<>(available);
            Collections.shuffle(p, random);
            return new Pick(new ArrayList<>(p.subList(0, count)), fixedTheme);
        }

        List<Word> pool = byLevels(available, count <= 3 ? new HashSet<>(Arrays.asList(1))
                : new HashSet<>(Arrays.asList(1, 2)));
        if (count <= 3 && pool.size() < count) {
            pool = byLevels(available, new HashSet<>(Arrays.asList(1, 2)));
        }
        if (pool.size() < count) pool = available;

        if (count >= 7) {
            List<Word> shortPool = new ArrayList<>();
            for (Word w : pool) if (w.word.codePointCount(0, w.word.length()) <= 4) shortPool.add(w);
            if (shortPool.size() >= count) pool = shortPool;
        }

        int firstCap = count <= 6 ? 1 : 2;
        int[][] attempts = {{firstCap, 1}, {2, 1}, {Integer.MAX_VALUE, 1}, {Integer.MAX_VALUE, 0}};
        for (int[] a : attempts) {
            List<Word> found = tryPick(pool, count, a[0], a[1] == 1);
            if (found != null) return new Pick(found, null);
        }
        List<Word> p = new ArrayList<>(pool);
        Collections.shuffle(p, random);
        return new Pick(new ArrayList<>(p.subList(0, count)), null);
    }
}
