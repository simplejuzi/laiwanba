package com.dsh.toudingci;

import org.json.JSONArray;

/** JSONArray 的薄封装：吞掉 JSONException。 */
public class JArr extends JSONArray {
    @Override
    public JArr put(Object value) {
        try { super.put(value); } catch (Exception ignored) { }
        return this;
    }

    @Override
    public JArr put(int value) {
        try { super.put(value); } catch (Exception ignored) { }
        return this;
    }

    @Override
    public JArr put(long value) {
        try { super.put(value); } catch (Exception ignored) { }
        return this;
    }

    @Override
    public JArr put(boolean value) {
        try { super.put(value); } catch (Exception ignored) { }
        return this;
    }

    @Override
    public JArr put(double value) {
        try { super.put(value); } catch (Exception ignored) { }
        return this;
    }
}
