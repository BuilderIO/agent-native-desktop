package com.agentnative.dbeaver.assistant;

import java.util.List;
import org.eclipse.jface.dialogs.IDialogConstants;
import org.eclipse.jface.text.BadLocationException;
import org.eclipse.jface.text.IDocument;
import org.eclipse.jface.text.ITextSelection;
import org.eclipse.swt.SWT;
import org.eclipse.swt.dnd.Clipboard;
import org.eclipse.swt.dnd.TextTransfer;
import org.eclipse.swt.dnd.Transfer;
import org.eclipse.swt.layout.GridData;
import org.eclipse.swt.widgets.Button;
import org.eclipse.swt.widgets.Combo;
import org.eclipse.swt.widgets.Composite;
import org.eclipse.swt.widgets.Control;
import org.eclipse.swt.widgets.Shell;
import org.eclipse.swt.widgets.Text;
import org.eclipse.ui.texteditor.IDocumentProvider;
import org.eclipse.ui.texteditor.ITextEditor;
import org.jkiss.dbeaver.ui.UIUtils;
import org.jkiss.dbeaver.ui.dialogs.BaseDialog;

/** Shows exactly what will be sent, then the assistant's plain-text reply. Nothing here executes SQL. */
final class AskDialog extends BaseDialog {
    private static final int SEND_ID = IDialogConstants.CLIENT_ID + 1;
    private static final int COPY_ID = IDialogConstants.CLIENT_ID + 2;
    private static final int INSERT_ID = IDialogConstants.CLIENT_ID + 3;
    private static final long UNCLAIMED_NANOS = 20_000_000_000L;
    private static final long NO_REPLY_NANOS = 600_000_000_000L;
    private static final String UNCLAIMED_MESSAGE =
        "Agent Native did not pick this question up. Open the DBeaver page in Agent Native and send it again.";
    private static final String NO_REPLY_MESSAGE =
        "No reply came back. Check Agent Native, then send the question again.";

    private final AssistantBridge bridge;
    private final ITextEditor editor;
    private final String sql;
    private final String dialect;
    private final int insertOffset;
    private final List<AssistantBridge.Assistant> roster;

    private Combo assistantCombo;
    private Text questionText;
    private Text replyText;
    private String deliveryId;
    private long sentAt;
    private String reply = "";

    AskDialog(Shell shell, AssistantBridge bridge, ITextEditor editor, String sql, String dialect) {
        super(shell, "Ask assistant about selection", null);
        this.bridge = bridge;
        this.editor = editor;
        this.sql = sql;
        this.dialect = dialect;
        this.roster = bridge.assistants();
        ITextSelection selection = (ITextSelection) editor.getSelectionProvider().getSelection();
        this.insertOffset = selection.getOffset() + selection.getLength();
    }

    @Override
    protected boolean isResizable() {
        return true;
    }

    @Override
    protected Composite createDialogArea(Composite parent) {
        Composite area = super.createDialogArea(parent);
        Composite panel = UIUtils.createPlaceholder(area, 1);
        panel.setLayoutData(new GridData(GridData.FILL_BOTH));

        UIUtils.createControlLabel(panel, "Selected SQL (the only thing sent)");
        Text preview = new Text(panel, SWT.BORDER | SWT.READ_ONLY | SWT.MULTI | SWT.V_SCROLL | SWT.H_SCROLL);
        preview.setText(sql);
        GridData previewData = new GridData(GridData.FILL_HORIZONTAL);
        previewData.heightHint = 110;
        previewData.widthHint = 520;
        preview.setLayoutData(previewData);
        UIUtils.createInfoLabel(panel,
            "Connection details, results and schema are not sent. Nothing is run for you.");

        UIUtils.createControlLabel(panel, "Assistant");
        assistantCombo = new Combo(panel, SWT.DROP_DOWN | SWT.READ_ONLY);
        assistantCombo.setLayoutData(new GridData(GridData.FILL_HORIZONTAL));
        for (AssistantBridge.Assistant assistant : roster) assistantCombo.add("@" + assistant.name());
        if (!roster.isEmpty()) assistantCombo.select(preferredAssistant());

        UIUtils.createControlLabel(panel, "Question");
        questionText = new Text(panel, SWT.BORDER | SWT.SINGLE);
        questionText.setText("Explain this SQL and point out any problems.");
        questionText.setTextLimit(Payload.MAX_QUESTION);
        questionText.setLayoutData(new GridData(GridData.FILL_HORIZONTAL));

        UIUtils.createControlLabel(panel, "Reply");
        replyText = new Text(panel, SWT.BORDER | SWT.READ_ONLY | SWT.MULTI | SWT.WRAP | SWT.V_SCROLL);
        GridData replyData = new GridData(GridData.FILL_BOTH);
        replyData.heightHint = 160;
        replyText.setLayoutData(replyData);
        replyText.setText(roster.isEmpty()
            ? "No assistant is connected. Open Agent Native and connect Claude, then try again."
            : "");
        return area;
    }

    private int preferredAssistant() {
        for (int i = 0; i < roster.size(); i++) {
            if (roster.get(i).name().toLowerCase().contains("claude")) return i;
        }
        return 0;
    }

    @Override
    protected void createButtonsForButtonBar(Composite parent) {
        createButton(parent, SEND_ID, "Send", true).setEnabled(!roster.isEmpty());
        createButton(parent, COPY_ID, "Copy reply", false).setEnabled(false);
        createButton(parent, INSERT_ID, "Insert below as comment", false).setEnabled(false);
        createButton(parent, IDialogConstants.CLOSE_ID, "Close", false);
        getShell().getDisplay().timerExec(500, this::poll);
    }

    @Override
    protected void buttonPressed(int buttonId) {
        if (buttonId == SEND_ID) send();
        else if (buttonId == COPY_ID) copy();
        else if (buttonId == INSERT_ID) insert();
        else if (buttonId == IDialogConstants.CLOSE_ID) close();
        else super.buttonPressed(buttonId);
    }

    @Override
    public boolean close() {
        if (deliveryId != null) bridge.forget(deliveryId);
        return super.close();
    }

    private void send() {
        int index = assistantCombo.getSelectionIndex();
        if (index < 0 || deliveryId != null) return;
        try {
            Payload payload = Payload.of(sql, dialect, questionText.getText());
            deliveryId = bridge.submit(roster.get(index), payload);
        } catch (IllegalArgumentException e) {
            replyText.setText(e.getMessage());
            return;
        }
        sentAt = System.nanoTime();
        setInputsEnabled(false);
        replyText.setText("Waiting for @" + roster.get(index).name() + "...");
    }

    private void setInputsEnabled(boolean on) {
        getButton(SEND_ID).setEnabled(on);
        assistantCombo.setEnabled(on);
        questionText.setEnabled(on);
    }

    /** Runs for as long as the dialog is open, so no state of the bridge can leave it waiting for nothing. */
    private void poll() {
        Control shell = getShell();
        if (shell == null || shell.isDisposed()) return;
        if (deliveryId == null) {
            if (!bridge.enabled()) {
                setInputsEnabled(false);
                replyText.setText(AssistantBridge.OFF_MESSAGE);
                return;
            }
        } else {
            AssistantBridge.Reply next = bridge.reply(deliveryId);
            if (next != null) {
                reply = next.text();
                replyText.setText(reply);
                boolean ok = !next.error() && !reply.isBlank();
                getButton(COPY_ID).setEnabled(ok);
                getButton(INSERT_ID).setEnabled(ok);
                if (next.error()) return;
            } else {
                long waited = System.nanoTime() - sentAt;
                if (!bridge.claimed(deliveryId) && waited > UNCLAIMED_NANOS) giveUp(UNCLAIMED_MESSAGE);
                else if (waited > NO_REPLY_NANOS) giveUp(NO_REPLY_MESSAGE);
            }
        }
        shell.getDisplay().timerExec(500, this::poll);
    }

    private void giveUp(String message) {
        bridge.forget(deliveryId);
        deliveryId = null;
        setInputsEnabled(true);
        replyText.setText(message);
    }

    private void copy() {
        Clipboard clipboard = new Clipboard(getShell().getDisplay());
        try {
            clipboard.setContents(new Object[] {reply}, new Transfer[] {TextTransfer.getInstance()});
        } finally {
            clipboard.dispose();
        }
    }

    /** Inserts the reply as line comments after the selection, so it can never run as SQL. */
    private void insert() {
        IDocumentProvider provider = editor.getDocumentProvider();
        IDocument document = provider == null ? null : provider.getDocument(editor.getEditorInput());
        if (document == null || reply.isBlank()) return;
        StringBuilder comment = new StringBuilder("\n");
        for (String line : reply.strip().split("\\R", -1)) comment.append("-- ").append(line).append('\n');
        try {
            document.replace(Math.min(insertOffset, document.getLength()), 0, comment.toString());
        } catch (BadLocationException ignored) {
            // The document changed under the dialog; leave it alone.
        }
    }
}
