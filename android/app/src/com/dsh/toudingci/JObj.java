package com.dsh.toudingci;

import org.json.JSONObject;

/** JSONObject 的薄封装：吞掉 JSONException，写起来干净些。 */
public class JObj extends JSONObject {
    @Override
    public JObj put(String name, Object value) {
        try { super.put(name, value); } catch (Exception ignored) { }
        return this;
    }

    @Override
    public JObj put(String name, int value) {
        try { super.put(name, value); } catch (Exception ignored) { }
        return this;
    }

    @Override
    public JObj put(String name, long value) {
        try { super.put(name, value); } catch (Exception ignored) { }
        return this;
    }

    @Override
    public JObj put(String name, double value) {
        try { super.put(name, value); } catch (Exception ignored) { }
        return this;
    }

    @Override
    public JObj put(String name, boolean value) {
        try { super.put(name, value); } catch (Exception ignored) { }
        return this;
    }
}
