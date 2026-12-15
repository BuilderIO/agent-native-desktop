package com.agentnative.dbeaver.assistant;

import org.eclipse.core.commands.AbstractHandler;
import org.eclipse.core.commands.ExecutionEvent;
import org.eclipse.jface.dialogs.MessageDialog;
import org.eclipse.jface.text.ITextSelection;
import org.eclipse.jface.viewers.ISelection;
import org.eclipse.swt.widgets.Display;
import org.eclipse.swt.widgets.Shell;
import org.eclipse.ui.IEditorPart;
import org.eclipse.ui.handlers.HandlerUtil;
import org.eclipse.ui.texteditor.ITextEditor;
import org.jkiss.dbeaver.ui.editors.sql.SQLEditorBase;

/**
 * "Ask assistant about selection". Reads only the editor's text selection; with nothing selected it
 * stops. It never reads the whole script, never runs anything and never touches the connection.
 */
public final class AskHandler extends AbstractHandler {
    private static final String TITLE = "Ask assistant about selection";

    public AskHandler() {
        AssistantBridge bridge = Startup.bridge();
        if (bridge != null) {
            bridge.onEnabledChange(() -> {
                Display display = Display.getDefault();
                if (display != null && !display.isDisposed()) display.asyncExec(() -> setBaseEnabled(bridge.enabled()));
            });
        }
    }

    @Override
    public boolean isEnabled() {
        AssistantBridge bridge = Startup.bridge();
        return bridge != null && bridge.enabled();
    }

    @Override
    public Object execute(ExecutionEvent event) {
        Shell shell = HandlerUtil.getActiveShell(event);
        AssistantBridge bridge = Startup.bridge();
        if (bridge == null) {
            MessageDialog.openInformation(shell, TITLE,
                "Open DBeaver from Agent Native to ask an assistant about SQL.");
            return null;
        }
        if (!bridge.enabled()) {
            MessageDialog.openInformation(shell, TITLE, AssistantBridge.OFF_MESSAGE);
            return null;
        }
        IEditorPart part = HandlerUtil.getActiveEditor(event);
        if (!(part instanceof ITextEditor editor)) return null;
        ISelection selection = editor.getSelectionProvider().getSelection();
        String sql = selection instanceof ITextSelection text ? text.getText() : "";
        if (sql == null || sql.isBlank()) {
            MessageDialog.openInformation(shell, TITLE, "Select the SQL you want to ask about first.");
            return null;
        }
        if (sql.length() > Payload.MAX_SQL) {
            MessageDialog.openInformation(shell, TITLE,
                "Select a shorter piece of SQL. At most " + Payload.MAX_SQL + " characters can be sent.");
            return null;
        }
        new AskDialog(shell, bridge, editor, sql, dialectOf(part)).open();
        return null;
    }

    private static String dialectOf(IEditorPart part) {
        try {
            return part instanceof SQLEditorBase sql ? sql.getSQLDialect().getDialectId() : "";
        } catch (RuntimeException | LinkageError e) {
            return "";
        }
    }
}
