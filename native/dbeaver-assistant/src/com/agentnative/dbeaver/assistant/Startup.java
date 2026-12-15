package com.agentnative.dbeaver.assistant;

import org.eclipse.core.runtime.Platform;
import org.eclipse.ui.IStartup;

/** Starts the bridge when Agent Native launched DBeaver; a plain launch does nothing. */
public final class Startup implements IStartup {
    private static volatile AssistantBridge bridge;

    @Override
    public void earlyStartup() {
        if (bridge != null) return;
        try {
            String version = Platform.getProduct() == null
                ? ""
                : String.valueOf(Platform.getProduct().getDefiningBundle().getVersion());
            AssistantBridge started = AssistantBridge.startFromEnvironment(version);
            if (started != null) {
                bridge = started;
                Runtime.getRuntime().addShutdownHook(new Thread(started::close));
            }
        } catch (Exception | LinkageError ignored) {
            // The assistant is optional; SQL editing must never depend on it.
        }
    }

    public static AssistantBridge bridge() {
        return bridge;
    }
}
