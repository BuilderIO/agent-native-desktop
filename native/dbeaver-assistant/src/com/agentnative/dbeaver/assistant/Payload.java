package com.agentnative.dbeaver.assistant;

import java.util.regex.Pattern;

/**
 * The only data this plugin ever sends to an assistant: the SQL text the user selected, an optional
 * question the user typed, and the editor's dialect id. Nothing else is accepted, so connection
 * names, hosts, users, JDBC URLs, results and schema have no path out.
 */
public final class Payload {
    public static final int MAX_SQL = 6000;
    public static final int MAX_QUESTION = 500;
    private static final Pattern DIALECT = Pattern.compile("^[a-z0-9_.-]{1,40}$");

    public final String sql;
    public final String dialect;
    public final String question;

    private Payload(String sql, String dialect, String question) {
        this.sql = sql;
        this.dialect = dialect;
        this.question = question;
    }

    /** Throws {@link IllegalArgumentException} with a user-readable message when the input is not allowed. */
    public static Payload of(String selectedSql, String dialectId, String question) {
        if (selectedSql == null || selectedSql.isBlank()) {
            throw new IllegalArgumentException("Select the SQL you want to ask about first.");
        }
        if (selectedSql.length() > MAX_SQL) {
            throw new IllegalArgumentException(
                "Select a shorter piece of SQL. At most " + MAX_SQL + " characters can be sent.");
        }
        if (hasControlCharacters(selectedSql, true)) {
            throw new IllegalArgumentException("The selection contains characters that cannot be sent.");
        }
        String cleanQuestion = question == null ? "" : question.strip();
        if (cleanQuestion.length() > MAX_QUESTION) {
            throw new IllegalArgumentException("Keep the question under " + MAX_QUESTION + " characters.");
        }
        if (hasControlCharacters(cleanQuestion, false)) {
            throw new IllegalArgumentException("The question contains characters that cannot be sent.");
        }
        String cleanDialect = dialectId != null && DIALECT.matcher(dialectId).matches() ? dialectId : "";
        return new Payload(selectedSql, cleanDialect, cleanQuestion);
    }

    private static boolean hasControlCharacters(String value, boolean allowLayout) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            boolean layout = c == '\n' || c == '\r' || c == '\t';
            if (Character.isISOControl(c) && !(allowLayout && layout)) return true;
        }
        return false;
    }
}
