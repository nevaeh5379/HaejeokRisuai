package co.aiclient.risu;

import static org.junit.Assert.*;
import org.junit.Test;

public class CrashReportFormatterTest {
    @Test
    public void preservesExceptionTypeAndCallSiteWithoutUserData() {
        Throwable cause = new OutOfMemoryError("secret prompt and API key");
        cause.setStackTrace(new StackTraceElement[] {
            new StackTraceElement("co.aiclient.risu.NativeSqlitePlugin", "queryRows", "NativeSqlitePlugin.java", 471)
        });
        String report = CrashReportFormatter.exceptionStack(new RuntimeException("SQL with private bind", cause));
        assertTrue(report.contains("java.lang.OutOfMemoryError"));
        assertTrue(report.contains("NativeSqlitePlugin.java:471"));
        assertFalse(report.contains("secret prompt"));
        assertFalse(report.contains("private bind"));
    }

    @Test
    public void boundsDeepAndCyclicExceptionStacks() {
        RuntimeException first = new RuntimeException();
        RuntimeException second = new RuntimeException();
        first.initCause(second);
        second.initCause(first);
        StackTraceElement[] frames = new StackTraceElement[1000];
        for (int index = 0; index < frames.length; index++) {
            frames[index] = new StackTraceElement("Example", "run", "Example.java", index);
        }
        first.setStackTrace(frames);
        second.setStackTrace(frames);
        String report = CrashReportFormatter.exceptionStack(first);
        assertTrue(report.contains("remaining frames omitted"));
        assertFalse(report.contains("Example.java:999"));
        assertTrue(report.length() < 20000);
    }

    @Test
    public void distinguishesForegroundFailuresFromOrdinaryProcessEvictionAndUserStops() {
        assertTrue(CrashReportFormatter.shouldNotify(4, 400)); // Java crash even in background
        assertTrue(CrashReportFormatter.shouldNotify(5, 100)); // native crash
        assertTrue(CrashReportFormatter.shouldNotify(6, 100)); // ANR
        assertTrue(CrashReportFormatter.shouldNotify(3, 100)); // foreground LMK
        assertTrue(CrashReportFormatter.shouldNotify(2, 200)); // visible signal, cause uncertain
        assertFalse(CrashReportFormatter.shouldNotify(3, 400)); // ordinary cached process eviction
        assertFalse(CrashReportFormatter.shouldNotify(3, 0)); // no importance evidence
        assertFalse(CrashReportFormatter.shouldNotify(10, 100)); // explicit force stop
        assertFalse(CrashReportFormatter.shouldNotify(11, 100));
        assertFalse(CrashReportFormatter.shouldNotify(1, 100)); // app exit
        assertFalse(CrashReportFormatter.shouldNotify(16, 100)); // package update
    }

    @Test
    public void previewReturnsShortReportsUnchanged() {
        String shortReport = "Recorded at=1\nLast startup stage: startup:ready\n\nRisuAI Android diagnostics v1\n";
        assertEquals(shortReport, CrashReportFormatter.preview(shortReport, 2400));
        assertEquals("", CrashReportFormatter.preview(null, 2400));
        assertEquals("", CrashReportFormatter.preview("", 2400));
    }

    @Test
    public void previewPreservesSummaryHeaderAndTailCheckpointsOnCompleteLines() {
        StringBuilder report = new StringBuilder();
        report.append("Recorded at=999\n")
            .append("Last checkpoint: 999 sqlite:query-end rows=99 ms=1\n")
            .append("Last startup stage: startup:sql-migrate-messages\n")
            .append("WebView renderer crashed\n\n")
            .append("RisuAI Android diagnostics v1\n")
            .append("app=0.0.8275 code=8275 android=37\n")
            .append("Messages, prompts, API keys, SQL parameters and exception messages are not collected.\n");
        for (int i = 0; i < 120; i++) {
            report.append(1000 + i).append(" sqlite:query-end rows=").append(i).append(" ms=1\n");
        }

        String preview = CrashReportFormatter.preview(report.toString(), 1200);
        assertTrue(preview.length() <= 1200);
        assertTrue(preview.contains("Last startup stage: startup:sql-migrate-messages"));
        assertTrue(preview.contains("RisuAI Android diagnostics v1"));
        assertTrue(preview.contains("[earlier checkpoints omitted]"));
        assertTrue(preview.contains("1119 sqlite:query-end rows=119 ms=1"));
        assertFalse(preview.contains("1000 sqlite:query-end rows=0 ms=1"));
        int markerEnd = preview.indexOf("...[earlier checkpoints omitted]...\n")
            + "...[earlier checkpoints omitted]...\n".length();
        assertTrue(preview.substring(markerEnd).startsWith("1"));
    }

    @Test
    public void previewStillShowsTailCheckpointsWhenStackTraceIsHuge() {
        StringBuilder report = new StringBuilder();
        report.append("Recorded at=999\nLast startup stage: startup:sql-init\nException: java.lang.RuntimeException\n");
        for (int i = 0; i < 80; i++) {
            report.append("  at co.aiclient.risu.Example.frame").append(i).append("(Example.java:").append(i).append(")\n");
        }
        report.append("\nRisuAI Android diagnostics v1\n")
            .append("Messages, prompts, API keys, SQL parameters and exception messages are not collected.\n");
        for (int i = 0; i < 60; i++) {
            report.append(2000 + i).append(" startup:step-").append(i).append("\n");
        }

        String preview = CrashReportFormatter.preview(report.toString(), 1200);
        assertTrue(preview.length() <= 1200);
        assertTrue(preview.contains("Last startup stage: startup:sql-init"));
        assertTrue(preview.contains("2059 startup:step-59"));
    }

    @Test
    public void classifiesLegacyRelationalAndSchemaMetaStatements() {
        assertEquals("schema-meta", NativeSqlitePlugin.classifyStatement("SELECT name FROM sqlite_master WHERE type = 'table'"));
        assertEquals("settings", NativeSqlitePlugin.classifyStatement("SELECT key FROM system__settings"));
        assertEquals("settings", NativeSqlitePlugin.classifyStatement("INSERT INTO system__setting_values VALUES (?)"));
        assertEquals("modules", NativeSqlitePlugin.classifyStatement("SELECT * FROM system__module_records"));
        assertEquals("plugin storage", NativeSqlitePlugin.classifyStatement("SELECT * FROM system__plugin_custom_storage"));
        assertEquals("plugins", NativeSqlitePlugin.classifyStatement("SELECT * FROM system__plugin_records"));
        assertEquals("presets", NativeSqlitePlugin.classifyStatement("SELECT * FROM system__bot_presets"));
        assertEquals("characters", NativeSqlitePlugin.classifyStatement("SELECT * FROM character__characters"));
        assertEquals("chats", NativeSqlitePlugin.classifyStatement("SELECT * FROM chat__chats"));
        assertEquals("messages", NativeSqlitePlugin.classifyStatement("SELECT * FROM chat__messages"));
        assertEquals("cold-storage", NativeSqlitePlugin.classifyStatement("SELECT * FROM cold__archives"));
        assertEquals("system", NativeSqlitePlugin.classifyStatement("SELECT * FROM system__storage_meta"));
        assertEquals("message metadata", NativeSqlitePlugin.classifyStatement("SELECT * FROM message_extension_nodes"));
        assertEquals("chat metadata", NativeSqlitePlugin.classifyStatement("SELECT * FROM chat_extension_nodes"));
        assertEquals("character metadata", NativeSqlitePlugin.classifyStatement("SELECT * FROM character_extension_nodes"));
    }
}
