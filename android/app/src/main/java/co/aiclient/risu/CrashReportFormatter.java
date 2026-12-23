package co.aiclient.risu;

/** Bounded diagnostics: exception messages may contain SQL, prompts or credentials. */
final class CrashReportFormatter {
    private static final String OMITTED_MARKER = "\n...[earlier checkpoints omitted]...\n";
    private static final String HEADER_START = "RisuAI Android diagnostics v1";
    private static final String HEADER_END_MARKER =
        "\nMessages, prompts, API keys, SQL parameters and exception messages are not collected.\n";

    private CrashReportFormatter() {}

    /**
     * Builds a bounded report preview that preserves the top failure summary,
     * the device header when present, and the most recent tail checkpoints
     * without slicing mid-line.
     */
    static String preview(String report, int maxChars) {
        if (report == null || report.isEmpty() || maxChars <= 0) return "";
        if (report.length() <= maxChars) return report;

        int splitIndex = report.indexOf("\n\n");
        if (splitIndex < 0) {
            int headLimit = Math.max(0, maxChars / 2 - OMITTED_MARKER.length() / 2);
            String head = clampAtLineEnd(report, headLimit);
            int tailBudget = maxChars - head.length() - OMITTED_MARKER.length();
            if (tailBudget <= 0) return report.substring(0, maxChars);
            String tail = sliceTailAtLineStart(report, tailBudget);
            return head + OMITTED_MARKER + tail;
        }

        String summary = report.substring(0, splitIndex);
        String journal = report.substring(splitIndex + 2);
        String header = "";
        String body = journal;
        if (journal.startsWith(HEADER_START)) {
            int headerEnd = journal.indexOf(HEADER_END_MARKER);
            if (headerEnd >= 0) {
                int afterHeader = headerEnd + HEADER_END_MARKER.length();
                header = journal.substring(0, afterHeader);
                body = journal.substring(afterHeader);
            }
        }

        int reservedForTail = Math.max(1, maxChars / 3);
        int summaryLimit = maxChars - header.length() - OMITTED_MARKER.length() - reservedForTail - 2;
        if (summaryLimit < 64) {
            summaryLimit = Math.max(0, maxChars / 2 - 2);
            header = "";
            body = journal;
        }
        String clampedSummary = clampAtLineEnd(summary, summaryLimit);
        String prefix = clampedSummary + "\n\n" + header;
        if (prefix.length() + OMITTED_MARKER.length() >= maxChars) {
            prefix = clampAtLineEnd(prefix, Math.max(0, maxChars - OMITTED_MARKER.length() - reservedForTail));
        }

        int tailBudget = maxChars - prefix.length() - OMITTED_MARKER.length();
        if (tailBudget <= 0) return prefix.substring(0, Math.min(prefix.length(), maxChars));
        if (body.length() <= tailBudget) return prefix + body;
        return prefix + OMITTED_MARKER + sliceTailAtLineStart(body, tailBudget);
    }

    private static String clampAtLineEnd(String text, int maxLength) {
        if (text.length() <= maxLength) return text;
        if (maxLength <= 0) return "";
        int newline = text.lastIndexOf('\n', maxLength);
        return newline > 0 ? text.substring(0, newline) : text.substring(0, maxLength);
    }

    private static String sliceTailAtLineStart(String text, int maxLength) {
        if (text.length() <= maxLength) return text;
        if (maxLength <= 0) return "";
        int start = text.length() - maxLength;
        int nextNewline = text.indexOf('\n', start);
        if (nextNewline >= 0 && nextNewline + 1 < text.length()) {
            return text.substring(nextNewline + 1);
        }
        return text.substring(start);
    }

    static String exceptionStack(Throwable error) {
        StringBuilder text = new StringBuilder();
        for (int depth = 0; error != null && depth < 5; depth++) {
            text.append(depth == 0 ? "Exception: " : "Caused by: ")
                .append(error.getClass().getName()).append('\n');
            StackTraceElement[] frames = error.getStackTrace();
            for (int index = 0; index < Math.min(frames.length, 48); index++) {
                text.append("  at ").append(frames[index]).append('\n');
            }
            if (frames.length > 48) text.append("  [remaining frames omitted]\n");
            Throwable cause = error.getCause();
            if (cause == error) break;
            error = cause;
        }
        return text.toString();
    }

    static boolean shouldNotify(int reason, int importance) {
        // ApplicationExitInfo constants, kept here so policy is JVM-testable.
        // CRASH, CRASH_NATIVE, ANR, INITIALIZATION_FAILURE, EXCESSIVE_RESOURCE_USAGE.
        if (reason >= 4 && reason <= 7 || reason == 9) return true;
        // UNKNOWN, SIGNALED, LOW_MEMORY, DEPENDENCY_DIED: foreground/visible only.
        // Cached-process eviction and explicit user stops are ordinary lifecycle events.
        return (reason == 0 || reason == 2 || reason == 3 || reason == 12)
            && importance > 0 && importance <= 200;
    }
}
