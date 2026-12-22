package com.dsh.toudingci;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.List;

/** 两款新游戏的素材：不能说/不能做的卡，以及卧底词对。 */
public class Deck {

    public final List<String> taboo = new ArrayList<>();
    public final List<String[]> undercover = new ArrayList<>();

    public Deck(GameServer.AssetSource assets) {
        load(assets, "data/taboo.txt", taboo);
        List<String> lines = new ArrayList<>();
        load(assets, "data/undercover.txt", lines);
        for (String line : lines) {
            String[] parts = line.split("\\|");
            if (parts.length != 2) continue;
            String a = parts[0].trim();
            String b = parts[1].trim();
            if (a.isEmpty() || b.isEmpty()) continue;
            undercover.add(new String[]{a, b});
        }
    }

    private static void load(GameServer.AssetSource assets, String name, List<String> out) {
        try {
            InputStream raw = assets.open(name);
            BufferedReader br = new BufferedReader(new InputStreamReader(raw, "UTF-8"));
            String line;
            while ((line = br.readLine()) != null) {
                line = line.trim();
                if (line.isEmpty() || line.startsWith("#")) continue;
                out.add(line);
            }
            br.close();
        } catch (IOException ignored) {
        }
    }
}
