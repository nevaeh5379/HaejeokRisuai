package co.aiclient.risu;

import android.database.Cursor;
import android.database.DatabaseUtils;
import android.database.sqlite.SQLiteCursor;
import android.database.sqlite.SQLiteDatabase;
import android.util.Base64;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedWriter;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.PipedInputStream;
import java.io.PipedOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "NativeSqlite")
public class NativeSqlitePlugin extends Plugin {
    private static final int PIPE_BUFFER_SIZE = 512 * 1024;
    private static final int PROGRESS_STATEMENT_INTERVAL = 25;
    private static final int QUERY_FALLBACK_PAGE_ROWS = 128;
    private static final int LARGE_TEXT_CHUNK_CHARS = 256 * 1024;
    private static final int LARGE_BLOB_CHUNK_BYTES = 512 * 1024;
    private static final String TAG = "RisuNativeSqlite";
    private static final Pattern CURSOR_REQUIRED_POS = Pattern.compile("requiredPos=(\\d+)");

    // Every SQLiteDatabase operation runs on this one thread. Android's
    // transaction state is thread-local, so this also lets a transaction span
    // multiple Capacitor bridge calls without opening another DB connection.
    private final ExecutorService dbExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService ioExecutor = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, RestoreSession> restoreSessions = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, SqliteQueryStream> queryStreams = new ConcurrentHashMap<>();
    private final ScheduledExecutorService queryWatchdog = Executors.newSingleThreadScheduledExecutor();
    private final List<Runnable> deferredReads = new ArrayList<>();

    private SQLiteDatabase db;
    private String databaseName;
    private String activeTransactionId;

    @Override
    public void load() {
        queryWatchdog.scheduleWithFixedDelay(() -> {
            long now = System.nanoTime();
            queryStreams.forEach((id, stream) -> {
                if (stream.expire(now)) queryStreams.remove(id, stream);
            });
        }, 1, 1, TimeUnit.SECONDS);
    }

    @PluginMethod
    public void open(PluginCall call) {
        String database = call.getString("database", "risuai-local");
        if (!isValidDatabaseName(database)) {
            call.reject("Invalid SQLite database name");
            return;
        }
        // Cancel any streams left behind by a previous WebView lifecycle (e.g.
        // location.reload()) before queuing on dbExecutor so blocked pipes
        // release the single DB thread immediately.
        cancelQueryStreams();
        cancelRestoreSessions();
        dbExecutor.execute(() -> {
            try {
                if (db != null && db.isOpen()) {
                    if (!database.equals(databaseName)) {
                        throw new IOException("A different SQLite database is already open");
                    }
                    if (activeTransactionId != null) {
                        Log.w(TAG, "Rolling back stale native SQLite transaction on reopen: " + activeTransactionId);
                        rollbackActiveTransaction();
                    }
                    call.resolve();
                    return;
                }
                File databaseFile = getContext().getDatabasePath(database + "SQLite.db");
                File parent = databaseFile.getParentFile();
                if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
                    throw new IOException("Unable to create SQLite database directory");
                }
                db = SQLiteDatabase.openOrCreateDatabase(databaseFile, null);
                databaseName = database;
                db.setForeignKeyConstraintsEnabled(true);
                try {
                    db.enableWriteAheadLogging();
                } catch (Exception error) {
                    Log.w(TAG, "Unable to enable WAL; continuing with SQLite default journal mode", error);
                }
                applyLowMemoryPragmas();
                call.resolve();
            } catch (Exception error) {
                closeDatabaseQuietly();
                call.reject("Failed to open native SQLite database: " + errorMessage(error), error);
            }
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        cancelQueryStreams();
        dbExecutor.execute(() -> {
            try {
                if (activeTransactionId != null) rollbackActiveTransaction();
                closeDatabaseQuietly();
                call.resolve();
            } catch (Exception error) {
                call.reject("Failed to close native SQLite database: " + errorMessage(error), error);
            }
        });
    }

    @PluginMethod
    public void queryStreamOpen(PluginCall call) {
        SqliteQueryStream stream = null;
        String id = UUID.randomUUID().toString();
        String transactionId = call.getString("transactionId");
        try {
            List<SqlStatement> queries = readStatements(call.getArray("queries"));
            stream = new SqliteQueryStream();
            queryStreams.put(id, stream);
            SqliteQueryStream pending = stream;
            if (transactionId != null && !transactionId.isEmpty()) {
                dbExecutor.execute(() -> runTransactionQueryStream(pending, queries, transactionId));
            } else {
                runWhenTransactionIdle(() -> runQueryStream(pending, queries));
            }
            JSObject result = new JSObject();
            result.put("id", id);
            call.resolve(result);
        } catch (Exception error) {
            queryStreams.remove(id);
            if (stream != null) stream.cancel();
            call.reject("Failed to open SQLite query stream: " + errorMessage(error), error);
        }
    }

    @PluginMethod
    public void queryStreamRead(PluginCall call) {
        String id = call.getString("id");
        SqliteQueryStream stream = id == null ? null : queryStreams.get(id);
        if (stream == null) {
            call.reject("Unknown SQLite query stream");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                byte[] chunk = stream.read();
                JSObject result = new JSObject();
                result.put("data", chunk == null ? "" : Base64.encodeToString(chunk, Base64.NO_WRAP));
                result.put("done", chunk == null);
                call.resolve(result);
            } catch (Exception error) {
                queryStreams.remove(id, stream);
                stream.cancel();
                call.reject("Failed to read SQLite query stream: " + errorMessage(error), error);
            }
        });
    }

    @PluginMethod
    public void queryStreamClose(PluginCall call) {
        String id = call.getString("id");
        SqliteQueryStream stream = id == null ? null : queryStreams.remove(id);
        if (stream != null) stream.cancel();
        call.resolve();
    }

    private void runQueryStream(SqliteQueryStream stream, List<SqlStatement> queries) {
        runQueryStreamInternal(stream, queries, null);
    }

    private void runTransactionQueryStream(
        SqliteQueryStream stream,
        List<SqlStatement> queries,
        String transactionId
    ) {
        runQueryStreamInternal(stream, queries, transactionId);
    }

    private void runQueryStreamInternal(
        SqliteQueryStream stream,
        List<SqlStatement> queries,
        String transactionId
    ) {
        Exception failure = null;
        try {
            stream.checkCancelled();
            if (transactionId != null) {
                ensureTransaction(transactionId);
            } else {
                ensureOpen();
            }
            BufferedWriter output = stream.writer();
            SqliteQueryJsonWriter writer = new SqliteQueryJsonWriter(output);
            for (int index = 0; index < queries.size(); index++) {
                stream.checkCancelled();
                SqlStatement query = queries.get(index);
                writeQuery(writer, index, query.sql, query.bind);
                writer.endQuery(index);
            }
            output.flush();
        } catch (Exception error) {
            failure = error;
        } finally {
            // Publish failure before closing the pipe, so EOF cannot look successful.
            stream.finish(failure);
        }
    }

    private void cancelQueryStreams() {
        queryStreams.values().forEach(SqliteQueryStream::cancel);
        queryStreams.clear();
    }

    @PluginMethod
    public void beginTransaction(PluginCall call) {
        Long expectedRevision = nullableLong(call.getData().opt("expectedRevision"));
        dbExecutor.execute(() -> {
            try {
                ensureOpen();
                if (activeTransactionId != null) {
                    throw new IllegalStateException("A native SQLite transaction is already active");
                }
                String id = UUID.randomUUID().toString();
                db.beginTransaction();
                try {
                    verifyRevision(expectedRevision);
                    activeTransactionId = id;
                } catch (Exception error) {
                    if (db.inTransaction()) db.endTransaction();
                    throw error;
                }
                JSObject result = new JSObject();
                result.put("id", id);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Failed to begin native SQLite transaction: " + errorMessage(error), error);
            }
        });
    }

    @PluginMethod
    public void executeBatch(PluginCall call) {
        String id = call.getString("id");
        final List<SqlStatement> statements;
        try {
            statements = readStatements(call.getArray("statements"));
        } catch (Exception error) {
            call.reject("Invalid native SQLite statement batch", error);
            return;
        }
        dbExecutor.execute(() -> {
            try {
                ensureTransaction(id);
                long startedAt = System.nanoTime();
                for (SqlStatement statement : statements) {
                    executeStatement(statement.sql, statement.bind);
                }
                long elapsedMs = (System.nanoTime() - startedAt) / 1_000_000L;
                if (elapsedMs >= 500L) {
                    AndroidCrashDiagnostics.checkpoint(
                        "sqlite:batch-slow count=" + statements.size() + " ms=" + elapsedMs
                    );
                }
                JSObject result = new JSObject();
                result.put("statements", statements.size());
                result.put("changes", queryLastChanges());
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Native SQLite batch failed: " + errorMessage(error), error);
            }
        });
    }

    @PluginMethod
    public void commitTransaction(PluginCall call) {
        String id = call.getString("id");
        dbExecutor.execute(() -> {
            try {
                ensureTransaction(id);
                db.setTransactionSuccessful();
                db.endTransaction();
                activeTransactionId = null;
                flushDeferredReads();
                call.resolve();
            } catch (Exception error) {
                try {
                    rollbackActiveTransaction();
                } catch (Exception ignored) {}
                call.reject("Failed to commit native SQLite transaction: " + errorMessage(error), error);
            }
        });
    }

    @PluginMethod
    public void rollbackTransaction(PluginCall call) {
        String id = call.getString("id");
        dbExecutor.execute(() -> {
            try {
                ensureTransaction(id);
                rollbackActiveTransaction();
                call.resolve();
            } catch (Exception error) {
                call.reject("Failed to roll back native SQLite transaction: " + errorMessage(error), error);
            }
        });
    }

    @PluginMethod
    public void restoreOpen(PluginCall call) {
        Long expectedRevision = nullableLong(call.getData().opt("expectedRevision"));
        String transactionId = call.getString("transactionId");
        if ((expectedRevision == null) == (transactionId == null)) {
            call.reject("Provide either expectedRevision or transactionId");
            return;
        }
        try {
            String id = UUID.randomUUID().toString();
            RestoreSession session = new RestoreSession(id);
            restoreSessions.put(id, session);
            if (transactionId == null) {
                runWhenTransactionIdle(() -> runRestore(session, expectedRevision));
            } else {
                dbExecutor.execute(() -> runTransactionStream(session, transactionId));
            }
            ioExecutor.execute(() -> {
                try {
                    session.started.get();
                    JSObject result = new JSObject();
                    result.put("id", id);
                    call.resolve(result);
                } catch (Exception error) {
                    restoreSessions.remove(id);
                    closeOutput(session);
                    closeInput(session);
                    call.reject("Failed to open native SQLite restore stream: " + errorMessage(error), error);
                }
            });
        } catch (Exception error) {
            call.reject("Failed to create native SQLite restore stream", error);
        }
    }

    @PluginMethod
    public void restoreAppend(PluginCall call) {
        String id = call.getString("id");
        String encoded = call.getString("data");
        RestoreSession session = id == null ? null : restoreSessions.get(id);
        if (session == null || encoded == null) {
            call.reject("Unknown restore session or missing data");
            return;
        }
        if (encoded.length() > 256 * 1024) {
            call.reject("Native SQLite stream chunk exceeds transport limit");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                if (session.cancelled.get()) throw new IOException("Restore session was cancelled");
                byte[] chunk = Base64.decode(encoded, Base64.DEFAULT);
                synchronized (session.output) {
                    session.output.write(chunk);
                    session.output.flush();
                }
                call.resolve();
            } catch (Exception error) {
                call.reject("Failed to append native SQLite restore data: " + errorMessage(error), error);
            }
        });
    }

    @PluginMethod
    public void restoreFinish(PluginCall call) {
        String id = call.getString("id");
        RestoreSession session = id == null ? null : restoreSessions.get(id);
        if (session == null) {
            call.reject("Unknown restore session");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                closeOutput(session);
                int statements = session.result.get();
                JSObject result = new JSObject();
                result.put("statements", statements);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Native SQLite restore failed: " + errorMessage(error), error);
            } finally {
                restoreSessions.remove(id);
                closeInput(session);
            }
        });
    }

    @PluginMethod
    public void restoreAbort(PluginCall call) {
        String id = call.getString("id");
        RestoreSession session = id == null ? null : restoreSessions.remove(id);
        if (session != null) {
            session.cancelled.set(true);
            closeOutput(session);
            closeInput(session);
        }
        call.resolve();
    }

    private void runRestore(RestoreSession session, Long expectedRevision) {
        int statements = 0;
        try {
            ensureOpen();
            if (activeTransactionId != null) {
                throw new IllegalStateException("A native SQLite transaction is already active");
            }
            db.beginTransaction();
            try {
                verifyRevision(expectedRevision);
                session.started.complete(null);
                statements = applyStreamStatements(session);
                if (session.cancelled.get()) {
                    throw new IOException("Restore session was cancelled");
                }
                db.setTransactionSuccessful();
                reportProgress(session.id, statements, "committing", true);
            } finally {
                if (db.inTransaction()) db.endTransaction();
            }
            session.result.complete(statements);
        } catch (Exception error) {
            session.started.completeExceptionally(error);
            session.result.completeExceptionally(error);
        } finally {
            closeInput(session);
        }
    }

    // Runs on the same thread that began the caller's transaction. EOF ends
    // only this statement stream: the caller still owns commit/rollback.
    private void runTransactionStream(RestoreSession session, String transactionId) {
        try {
            ensureTransaction(transactionId);
            session.started.complete(null);
            AndroidCrashDiagnostics.checkpoint("sqlite:tx-stream-start");
            long startedAt = System.nanoTime();
            int statements = applyStreamStatements(session);
            long elapsedMs = (System.nanoTime() - startedAt) / 1_000_000L;
            AndroidCrashDiagnostics.checkpoint(
                "sqlite:tx-stream-end statements=" + statements + " ms=" + elapsedMs
            );
            if (session.cancelled.get()) throw new IOException("SQLite statement stream was cancelled");
            session.result.complete(statements);
        } catch (Exception error) {
            if (transactionId.equals(activeTransactionId)) {
                try { rollbackActiveTransaction(); } catch (Exception ignored) {}
            }
            session.started.completeExceptionally(error);
            session.result.completeExceptionally(error);
        } finally {
            closeInput(session);
        }
    }

    private int applyStreamStatements(RestoreSession session) throws Exception {
        return SqliteRestoreStreamParser.parse(
            new InputStreamReader(session.input, StandardCharsets.UTF_8),
            (sql, bind) -> {
                String stage = classifyStatement(sql);
                session.currentStage = stage;
                long started = android.os.SystemClock.elapsedRealtime();
                executeStatement(sql, bind);
                long elapsed = android.os.SystemClock.elapsedRealtime() - started;
                if (elapsed >= 1000L) {
                    Log.w(TAG, "Slow stream statement: stage=" + stage +
                        " elapsedMs=" + elapsed + " binds=" + bind.size() +
                        " sqlChars=" + sql.length());
                }
            },
            completed -> reportProgress(session.id, completed, session.currentStage, false)
        );
    }

    private void runWhenTransactionIdle(Runnable task) {
        dbExecutor.execute(() -> {
            if (activeTransactionId != null) {
                deferredReads.add(task);
                return;
            }
            task.run();
        });
    }

    private void flushDeferredReads() {
        if (deferredReads.isEmpty()) return;
        List<Runnable> pending = new ArrayList<>(deferredReads);
        deferredReads.clear();
        for (Runnable task : pending) dbExecutor.execute(task);
    }

    private void rollbackActiveTransaction() {
        try {
            if (db != null && db.inTransaction()) db.endTransaction();
        } finally {
            activeTransactionId = null;
            flushDeferredReads();
        }
    }

    private void ensureTransaction(String id) {
        ensureOpen();
        if (id == null || activeTransactionId == null || !activeTransactionId.equals(id)) {
            throw new IllegalStateException("Unknown or inactive native SQLite transaction");
        }
    }

    private void ensureOpen() {
        if (db == null || !db.isOpen()) throw new IllegalStateException("Native SQLite database is not open");
    }

    private void verifyRevision(Long expectedRevision) throws IOException {
        if (expectedRevision == null) return;
        try (Cursor cursor = queryCursor(
            "SELECT revision FROM system_storage_meta WHERE singleton = 1",
            new ArrayList<>()
        )) {
            long actual = cursor.moveToFirst() ? cursor.getLong(0) : 0L;
            if (actual != expectedRevision.longValue()) {
                throw new IOException(
                    "SQLite revision conflict: expected " + expectedRevision + ", got " + actual
                );
            }
        }
    }

    private void writeQuery(SqliteQueryJsonWriter writer, int index, String sql, List<Object> bind)
        throws IOException {
        AndroidCrashDiagnostics.checkpoint("sqlite:query-start " + classifyStatement(sql));
        long startedAt = System.nanoTime();
        long[] emitted = { 0 };
        try {
            writeCursorRows(writer, index, sql, bind, emitted);
        } catch (RuntimeException error) {
            if (!isCursorWindowRowTooLarge(error)) throw error;
            String innerSql = normalizeSubquerySql(sql);
            String[] columns = queryColumnNames(innerSql, bind);
            long total = queryCount(innerSql, bind);
            Long badRow = cursorWindowRequiredPos(error);
            if (badRow != null && badRow >= emitted[0] && badRow < total) {
                try {
                    // Retain the direct jump optimization for a late oversized node:
                    // do not replay thousands of prefix rows in LIMIT/OFFSET pages.
                    if (badRow > emitted[0]) {
                        writeCursorRows(writer, index,
                            wrapQueryRange(innerSql, emitted[0], badRow - emitted[0]), bind, emitted);
                    }
                    SqlStatement direct = directRelationalNodeQuery(innerSql, bind, badRow, columns);
                    writeOversizedRow(writer, index, direct == null ? innerSql : direct.sql,
                        direct == null ? bind : direct.bind, columns, direct == null ? badRow : 0);
                    emitted[0]++;
                } catch (RuntimeException retryError) {
                    if (!isCursorWindowRowTooLarge(retryError)) throw retryError;
                }
            }
            // Previously emitted rows remain valid. Resume after them, never replay them.
            writeQueryRange(writer, index, innerSql, bind, columns, emitted[0], total - emitted[0], emitted);
        }
        long elapsedMs = (System.nanoTime() - startedAt) / 1_000_000L;
        AndroidCrashDiagnostics.checkpoint("sqlite:query-end rows=" + emitted[0] + " ms=" + elapsedMs);
        if (elapsedMs >= 100) {
            Log.i(TAG, "Slow " + classifyStatement(sql) + " query" + queryDiagnosticSuffix(sql, bind) +
                ": " + elapsedMs + " ms, " + emitted[0] + " rows");
        }
    }

    private void writeCursorRows(
        SqliteQueryJsonWriter writer, int queryIndex, String sql, List<Object> bind, long[] emitted
    ) throws IOException {
        try (Cursor cursor = queryCursor(sql, bind)) {
            while (cursor.moveToNext()) {
                writer.beginRow(queryIndex);
                for (int column = 0; column < cursor.getColumnCount(); column++) {
                    writer.column(cursor.getColumnName(column));
                    if (cursor.getType(column) == Cursor.FIELD_TYPE_BLOB) {
                        writer.beginBlob();
                        writer.blobChunk(cursor.getBlob(column));
                        writer.endBlob();
                    } else writer.scalar(readCursorValue(cursor, column));
                }
                writer.endRow();
                emitted[0]++;
            }
        }
    }

    private Object readCursorValue(Cursor cursor, int index) {
        switch (cursor.getType(index)) {
            case Cursor.FIELD_TYPE_INTEGER: return cursor.getLong(index);
            case Cursor.FIELD_TYPE_FLOAT: return cursor.getDouble(index);
            case Cursor.FIELD_TYPE_STRING: return cursor.getString(index);
            default: return null;
        }
    }

    private void writeQueryRange(
        SqliteQueryJsonWriter writer, int queryIndex, String innerSql, List<Object> bind,
        String[] columns, long offset, long count, long[] emitted
    ) throws IOException {
        while (count > 0) {
            long pageCount = Math.min(count, QUERY_FALLBACK_PAGE_ROWS);
            writeQueryPage(writer, queryIndex, innerSql, bind, columns, offset, pageCount, emitted);
            offset += pageCount;
            count -= pageCount;
        }
    }

    private void writeQueryPage(
        SqliteQueryJsonWriter writer, int queryIndex, String innerSql, List<Object> bind,
        String[] columns, long offset, long count, long[] emitted
    ) throws IOException {
        long before = emitted[0];
        try {
            writeCursorRows(writer, queryIndex, wrapQueryRange(innerSql, offset, count), bind, emitted);
            return;
        } catch (RuntimeException error) {
            if (!isCursorWindowRowTooLarge(error)) throw error;
        }
        long completed = emitted[0] - before;
        offset += completed;
        count -= completed;
        if (count == 1) {
            SqlStatement direct = directRelationalNodeQuery(innerSql, bind, offset, columns);
            writeOversizedRow(writer, queryIndex, direct == null ? innerSql : direct.sql,
                direct == null ? bind : direct.bind, columns, direct == null ? offset : 0);
            emitted[0]++;
        } else if (count > 1) {
            long left = count / 2;
            writeQueryPage(writer, queryIndex, innerSql, bind, columns, offset, left, emitted);
            writeQueryPage(writer, queryIndex, innerSql, bind, columns, offset + left, count - left, emitted);
        }
    }

    /**
     * Resolves an oversized row in either a relational-schema-v3 value table
     * (`system__setting_values`, `system__module_values`, `system__plugin_values`)
     * or a legacy extension-node table to a single composite primary-key lookup
     * so `writeOversizedColumn` does not repeat the full ordered scan + OFFSET
     * for every 256 KiB chunk.
     */
    private SqlStatement directRelationalNodeQuery(
        String innerSql,
        List<Object> bind,
        long rowOffset,
        String[] columns
    ) {
        String[] valueTable = valueTableOf(innerSql);
        if (valueTable != null) {
            return oversizedRowByPk(innerSql, bind, rowOffset, columns, valueTable[0], valueTable[1]);
        }
        if (bind == null || bind.isEmpty() || !innerSql.contains("ORDER BY node_id")) {
            return null;
        }
        boolean hasKeyset = innerSql.contains("AND node_id > ?");
        if (innerSql.contains("FROM message_extension_nodes")
            && innerSql.contains("WHERE chat_id = ? AND message_id = ?")) {
            return resolveMessageExtensionNodeQuery(bind, rowOffset, hasKeyset);
        }
        String table = null;
        String ownerColumn = null;
        if (innerSql.contains("FROM setting_extension_nodes") && innerSql.contains("WHERE setting_key = ?")) {
            table = "setting_extension_nodes";
            ownerColumn = "setting_key";
        } else if (innerSql.contains("FROM module_extension_nodes") && innerSql.contains("WHERE module_id = ?")) {
            table = "module_extension_nodes";
            ownerColumn = "module_id";
        } else if (innerSql.contains("FROM plugin_extension_nodes") && innerSql.contains("WHERE plugin_id = ?")) {
            table = "plugin_extension_nodes";
            ownerColumn = "plugin_id";
        } else if (innerSql.contains("FROM character_extension_nodes") && innerSql.contains("WHERE character_id = ?")) {
            table = "character_extension_nodes";
            ownerColumn = "character_id";
        } else if (innerSql.contains("FROM chat_extension_nodes") && innerSql.contains("WHERE chat_id = ?")) {
            table = "chat_extension_nodes";
            ownerColumn = "chat_id";
        } else if (innerSql.contains("FROM cold_extension_nodes") && innerSql.contains("WHERE archive_id = ?")) {
            table = "cold_extension_nodes";
            ownerColumn = "archive_id";
        }
        if (table == null) return null;
        if (hasKeyset ? bind.size() < 2 : bind.size() != 1) return null;

        List<Object> lookupBind = new ArrayList<>();
        lookupBind.add(bind.get(0));
        String whereClause = ownerColumn + " = ?";
        if (hasKeyset) {
            whereClause += " AND node_id > ?";
            lookupBind.add(bind.get(1));
        }
        Object nodeId = querySingleValue(
            "SELECT node_id AS v FROM " + table + " WHERE " + whereClause +
                " ORDER BY node_id LIMIT 1 OFFSET " + rowOffset,
            lookupBind
        );
        if (!(nodeId instanceof Number)) return null;

        List<Object> directBind = new ArrayList<>();
        directBind.add(bind.get(0));
        directBind.add(((Number) nodeId).longValue());
        String directSql =
            "SELECT node_id, parent_node_id, node_order, object_key, object_key_encoded, " +
            "value_type, text_value, encoded_text_value, number_value, boolean_value FROM " +
            table + " WHERE " + ownerColumn + " = ? AND node_id = ?";
        return new SqlStatement(directSql, directBind);
    }

    private SqlStatement resolveMessageExtensionNodeQuery(
        List<Object> bind,
        long rowOffset,
        boolean hasKeyset
    ) {
        if (hasKeyset ? bind.size() < 3 : bind.size() != 2) return null;
        List<Object> lookupBind = new ArrayList<>();
        lookupBind.add(bind.get(0));
        lookupBind.add(bind.get(1));
        String whereClause = "chat_id = ? AND message_id = ?";
        if (hasKeyset) {
            whereClause += " AND node_id > ?";
            lookupBind.add(bind.get(2));
        }
        Object nodeId = querySingleValue(
            "SELECT node_id AS v FROM message_extension_nodes WHERE " + whereClause +
                " ORDER BY node_id LIMIT 1 OFFSET " + rowOffset,
            lookupBind
        );
        if (!(nodeId instanceof Number)) return null;

        List<Object> directBind = new ArrayList<>();
        directBind.add(bind.get(0));
        directBind.add(bind.get(1));
        directBind.add(((Number) nodeId).longValue());
        String directSql =
            "SELECT node_id, parent_node_id, node_order, object_key, object_key_encoded, " +
            "value_type, text_value, encoded_text_value, number_value, boolean_value FROM " +
            "message_extension_nodes WHERE chat_id = ? AND message_id = ? AND node_id = ?";
        return new SqlStatement(directSql, directBind);
    }

    /**
     * Identifies the relational value table and its owner key column referenced by a query.
     * 쿼리가 참조하는 관계형 값 테이블과 소유자 키 컬럼을 식별함.
     *
     * @param sql SQL statement to inspect. 검사할 SQL 문.
     * @return Two-element array {@code {tableName, ownerColumn}}, or {@code null} when unmatched.
     *     {@code {tableName, ownerColumn}} 2원소 배열, 일치하지 않으면 {@code null}.
     */
    static String[] valueTableOf(String sql) {
        if (sql == null) return null;
        if (mentionsFromTable(sql, "system__plugin_values")) {
            return new String[] { "system__plugin_values", "plugin_id" };
        }
        if (mentionsFromTable(sql, "system__setting_values")) {
            return new String[] { "system__setting_values", "setting_key" };
        }
        if (mentionsFromTable(sql, "system__module_values")) {
            return new String[] { "system__module_values", "module_id" };
        }
        return null;
    }

    /**
     * Reports whether a SQL statement selects from the given table using quoted or unquoted syntax.
     * SQL 문이 따옴표 포함 여부와 무관하게 지정된 테이블에서 조회하는지 보고함.
     *
     * @param sql SQL statement to inspect. 검사할 SQL 문.
     * @param table Unquoted table name to match. 일치시킬 따옴표 없는 테이블명.
     * @return {@code true} if {@code sql} contains a {@code FROM} clause targeting {@code table}.
     *     {@code sql}에 {@code table}을 대상으로 하는 {@code FROM} 절이 있으면 {@code true}.
     */
    private static boolean mentionsFromTable(String sql, String table) {
        return sql.contains("FROM " + table)
            || sql.contains("FROM \"" + table + "\"")
            || sql.contains("from " + table)
            || sql.contains("from \"" + table + "\"");
    }

    /**
     * Finds the owner identifier column name in a query's result columns when {@code node_id} is also selected.
     * {@code node_id}가 함께 선택된 쿼리 결과 컬럼 목록에서 소유자 식별자 컬럼명을 찾음.
     *
     * @param ownerColumn Physical owner key column of the value table. 값 테이블의 물리적 소유자 키 컬럼.
     * @param columns Result column names returned by the query. 쿼리가 반환한 결과 컬럼명 배열.
     * @return Matching result column name (including {@code setting_key} alias), or {@code null} if unavailable.
     *     일치하는 결과 컬럼명({@code setting_key} 별칭 포함), 사용할 수 없으면 {@code null}.
     */
    static String ownerColumnIn(String ownerColumn, String[] columns) {
        if (columns == null) return null;
        boolean hasNodeId = false;
        String ownerResultColumn = null;
        for (String col : columns) {
            if ("node_id".equals(col)) hasNodeId = true;
            if (ownerColumn.equals(col) || "setting_key".equals(col)) {
                ownerResultColumn = col;
            }
        }
        return hasNodeId ? ownerResultColumn : null;
    }

    /**
     * Builds a single-row primary-key {@code SELECT} query that preserves the original result column names
     * so oversized text/blob columns can be chunked without rescanning the full subquery.
     * 초대형 텍스트/블롭 컬럼을 전체 서브쿼리 재스캔 없이 청크 단위로 읽을 수 있도록,
     * 원래 결과 컬럼명을 유지하는 단건 기본키 {@code SELECT} 쿼리를 생성함.
     *
     * @param table Physical value table name. 물리적 값 테이블명.
     * @param ownerColumn Physical owner key column of {@code table}. {@code table}의 물리적 소유자 키 컬럼.
     * @param columns Result column names to project. 투영할 결과 컬럼명 배열.
     * @return Parameterized SQL query selecting one row by {@code (ownerColumn, node_id)}.
     *     {@code (ownerColumn, node_id)}로 단건 행을 조회하는 매개변수화 SQL 쿼리.
     */
    static String selectRowByPkSql(String table, String ownerColumn, String[] columns) {
        StringBuilder sb = new StringBuilder("SELECT ");
        for (int index = 0; index < columns.length; index++) {
            if (index > 0) sb.append(", ");
            String col = columns[index];
            if ("setting_key".equals(col) && !"setting_key".equals(ownerColumn)) {
                sb.append(quoteIdentifier(ownerColumn)).append(" AS ").append(quoteIdentifier("setting_key"));
            } else {
                sb.append(quoteIdentifier(col));
            }
        }
        sb.append(" FROM ").append(quoteIdentifier(table))
            .append(" WHERE ").append(quoteIdentifier(ownerColumn)).append(" = ? AND \"node_id\" = ?");
        return sb.toString();
    }

    /**
     * Resolves an oversized row at {@code rowOffset} to a direct composite primary-key lookup
     * so {@link #writeOversizedRow} can read large cells in chunks without repeating {@code OFFSET} scans.
     * {@code rowOffset} 위치의 초대형 행을 복합 기본키 단건 조회로 변환하여
     * {@link #writeOversizedRow}가 {@code OFFSET} 스캔을 반복하지 않고 대용량 셀을 청크로 읽게 함.
     *
     * @param innerSql Normalized subquery that triggered a {@code CursorWindow} overflow.
     *     {@code CursorWindow} 초과를 유발한 정규화 서브쿼리.
     * @param bind Bind parameters for {@code innerSql}. {@code innerSql}의 바인드 매개변수.
     * @param rowOffset Zero-based offset of the oversized row within {@code innerSql}.
     *     {@code innerSql} 내 초대형 행의 0 기준 오프셋.
     * @param columns Result column names of {@code innerSql}. {@code innerSql}의 결과 컬럼명 배열.
     * @param table Physical value table name. 물리적 값 테이블명.
     * @param ownerColumn Physical owner key column of {@code table}. {@code table}의 물리적 소유자 키 컬럼.
     * @return Direct primary-key {@link SqlStatement}, or {@code null} when the row cannot be resolved.
     *     직통 기본키 {@link SqlStatement}, 해석할 수 없으면 {@code null}.
     */
    private SqlStatement oversizedRowByPk(
        String innerSql,
        List<Object> bind,
        long rowOffset,
        String[] columns,
        String table,
        String ownerColumn
    ) {
        String ownerResultColumn = ownerColumnIn(ownerColumn, columns);
        if (ownerResultColumn == null) return null;

        String lookupSql =
            "SELECT " + quoteIdentifier(ownerResultColumn) + " AS o, \"node_id\" AS n FROM (" +
            innerSql + ") AS risu_pk LIMIT 1 OFFSET " + rowOffset;
        Object ownerValue;
        Object nodeId;
        try (Cursor cursor = queryCursor(lookupSql, bind == null ? new ArrayList<>() : bind)) {
            if (!cursor.moveToFirst()) return null;
            ownerValue = readCursorValue(cursor, 0);
            nodeId = readCursorValue(cursor, 1);
        }
        if (!(ownerValue instanceof String) || !(nodeId instanceof Number)) return null;

        List<Object> directBind = new ArrayList<>();
        directBind.add(ownerValue);
        directBind.add(((Number) nodeId).longValue());
        return new SqlStatement(selectRowByPkSql(table, ownerColumn, columns), directBind);
    }

    private void writeOversizedRow(
        SqliteQueryJsonWriter writer, int queryIndex, String innerSql,
        List<Object> bind, String[] columns, long rowOffset
    ) throws IOException {
        StringBuilder metadataSql = new StringBuilder("SELECT ");
        for (int index = 0; index < columns.length; index++) {
            if (index > 0) metadataSql.append(", ");
            String quoted = quoteIdentifier(columns[index]);
            metadataSql.append("typeof(").append(quoted).append(") AS ").append(quoteIdentifier("t" + index));
            metadataSql.append(", length(").append(quoted).append(") AS ").append(quoteIdentifier("l" + index));
        }
        metadataSql.append(" FROM (").append(innerSql).append(") AS risu_large_row LIMIT 1 OFFSET ").append(rowOffset);
        try (Cursor metadata = queryCursor(metadataSql.toString(), bind)) {
            if (!metadata.moveToFirst()) throw new IOException("Oversized SQLite row disappeared");
            writer.beginRow(queryIndex);
            for (int index = 0; index < columns.length; index++) {
                writer.column(columns[index]);
                writeOversizedColumn(writer, innerSql, bind, columns[index], rowOffset,
                    metadata.getString(index * 2), metadata.getLong(index * 2 + 1));
            }
            writer.endRow();
        }
    }

    private void writeOversizedColumn(
        SqliteQueryJsonWriter writer, String innerSql, List<Object> bind,
        String column, long rowOffset, String type, long length
    ) throws IOException {
        String quoted = quoteIdentifier(column);
        if ("text".equals(type)) {
            writer.beginString();
            for (long start = 1; start <= length; start += LARGE_TEXT_CHUNK_CHARS) {
                Object chunk = querySingleValue(
                    "SELECT substr(" + quoted + ", " + start + ", " + LARGE_TEXT_CHUNK_CHARS + ") AS v FROM (" +
                        innerSql + ") AS risu_large_value LIMIT 1 OFFSET " + rowOffset, bind);
                if (chunk == null) throw new IOException("Oversized SQLite text disappeared");
                writer.stringChunk(chunk.toString());
            }
            writer.endString();
        } else if ("blob".equals(type)) {
            writer.beginBlob();
            for (long start = 1; start <= length; start += LARGE_BLOB_CHUNK_BYTES) {
                byte[] chunk = querySingleBlob(
                    "SELECT substr(" + quoted + ", " + start + ", " + LARGE_BLOB_CHUNK_BYTES + ") AS v FROM (" +
                        innerSql + ") AS risu_large_value LIMIT 1 OFFSET " + rowOffset, bind);
                if (chunk == null || chunk.length == 0) throw new IOException("Oversized SQLite blob disappeared");
                writer.blobChunk(chunk);
            }
            writer.endBlob();
        } else {
            writer.scalar(querySingleValue(
                "SELECT " + quoted + " AS v FROM (" + innerSql + ") AS risu_large_value LIMIT 1 OFFSET " + rowOffset, bind));
        }
    }

    private Object querySingleValue(String sql, List<Object> bind) {
        try (Cursor cursor = queryCursor(sql, bind)) {
            if (!cursor.moveToFirst()) return null;
            return readCursorValue(cursor, 0);
        }
    }

    private byte[] querySingleBlob(String sql, List<Object> bind) {
        try (Cursor cursor = queryCursor(sql, bind)) {
            if (!cursor.moveToFirst() || cursor.isNull(0)) return null;
            return cursor.getBlob(0);
        }
    }

    private String[] queryColumnNames(String innerSql, List<Object> bind) {
        try (Cursor cursor = queryCursor("SELECT * FROM (" + innerSql + ") AS risu_columns LIMIT 0", bind)) {
            return cursor.getColumnNames();
        }
    }

    private long queryCount(String innerSql, List<Object> bind) {
        Object value = querySingleValue("SELECT COUNT(*) FROM (" + innerSql + ") AS risu_count", bind);
        return value instanceof Number ? ((Number) value).longValue() : 0L;
    }

    private static String wrapQueryRange(String innerSql, long offset, long count) {
        return "SELECT * FROM (" + innerSql + ") AS risu_page LIMIT " + count + " OFFSET " + offset;
    }

    private static String normalizeSubquerySql(String sql) {
        String normalized = sql.trim();
        while (normalized.endsWith(";")) normalized = normalized.substring(0, normalized.length() - 1).trim();
        return normalized;
    }

    private static String quoteIdentifier(String identifier) {
        return "\"" + identifier.replace("\"", "\"\"") + "\"";
    }

    private static boolean isCursorWindowRowTooLarge(Throwable error) {
        Throwable current = error;
        while (current != null) {
            String message = current.getMessage();
            if (message != null && (
                message.contains("Row too big to fit into CursorWindow") ||
                message.contains("SQLiteBlobTooBigException") ||
                message.contains("CursorWindow") && message.contains("too big")
            )) return true;
            current = current.getCause();
        }
        return false;
    }

    private static Long cursorWindowRequiredPos(Throwable error) {
        while (error != null) {
            String message = error.getMessage();
            if (message != null) {
                Matcher matcher = CURSOR_REQUIRED_POS.matcher(message);
                if (matcher.find()) {
                    try { return Long.parseLong(matcher.group(1)); }
                    catch (NumberFormatException ignored) {}
                }
            }
            error = error.getCause();
        }
        return null;
    }

    private Cursor queryCursor(String sql, List<Object> bind) {
        return db.rawQueryWithFactory(
            (database, driver, editTable, query) -> {
                for (int index = 0; index < bind.size(); index++) {
                    DatabaseUtils.bindObjectToProgram(query, index + 1, bind.get(index));
                }
                return new SQLiteCursor(driver, editTable, query);
            },
            sql,
            new String[0],
            null
        );
    }

    private void executeStatement(String sql, List<Object> bind) {
        if (bind == null || bind.isEmpty()) db.execSQL(sql);
        else db.execSQL(sql, bind.toArray(new Object[0]));
    }

    private long queryLastChanges() {
        try (Cursor cursor = db.rawQuery("SELECT changes()", null)) {
            return cursor.moveToFirst() ? cursor.getLong(0) : 0L;
        }
    }

    private void applyLowMemoryPragmas() {
        try {
            db.execSQL("PRAGMA cache_size = -2000;");
            db.execSQL("PRAGMA temp_store = FILE;");
            try (Cursor cursor = db.rawQuery("PRAGMA mmap_size = 0", null)) {
                cursor.moveToFirst();
            }
        } catch (Exception error) {
            Log.w(TAG, "Unable to apply low-memory SQLite PRAGMAs; continuing with defaults", error);
        }
    }

    private static List<SqlStatement> readStatements(JSArray array) throws JSONException {
        if (array == null) throw new JSONException("statements is required");
        List<SqlStatement> statements = new ArrayList<>();
        for (int index = 0; index < array.length(); index++) {
            JSONObject item = array.getJSONObject(index);
            String sql = item.getString("sql");
            statements.add(new SqlStatement(sql, readBindArray(item.optJSONArray("bind"))));
        }
        return statements;
    }

    private static List<Object> readBindArray(JSONArray array) throws JSONException {
        List<Object> values = new ArrayList<>();
        if (array == null) return values;
        for (int index = 0; index < array.length(); index++) {
            if (array.isNull(index)) {
                values.add(null);
                continue;
            }
            Object value = array.get(index);
            if (value instanceof Boolean) {
                values.add(Boolean.TRUE.equals(value) ? 1L : 0L);
            } else if (value instanceof JSONObject && "Buffer".equals(((JSONObject) value).optString("type"))) {
                JSONArray data = ((JSONObject) value).optJSONArray("data");
                if (data == null) throw new JSONException("Invalid Buffer bind value");
                byte[] bytes = new byte[data.length()];
                for (int byteIndex = 0; byteIndex < data.length(); byteIndex++) {
                    bytes[byteIndex] = (byte) (data.getInt(byteIndex) & 0xff);
                }
                values.add(bytes);
            } else {
                values.add(value);
            }
        }
        return values;
    }

    private static Long nullableLong(Object value) {
        return value instanceof Number ? ((Number) value).longValue() : null;
    }

    private static boolean isValidDatabaseName(String database) {
        return database != null && database.matches("[A-Za-z0-9._-]+");
    }

    private static String queryDiagnosticSuffix(String sql, List<Object> bind) {
        if (
            (sql.contains("setting_extension_nodes") || sql.contains("system__setting_values")) &&
            bind != null &&
            !bind.isEmpty() &&
            bind.get(0) instanceof String
        ) {
            String key = ((String) bind.get(0)).replace("\n", "").replace("\r", "");
            if (key.length() > 80) key = key.substring(0, 80);
            return " [key=" + key + "]";
        }
        return "";
    }

    private static boolean mentionsTable(String sql, String table) {
        return sql.contains("FROM " + table)
            || sql.contains("JOIN " + table)
            || sql.contains("INTO " + table)
            || sql.contains("UPDATE " + table)
            || sql.contains("DELETE FROM " + table);
    }

    static String classifyStatement(String sql) {
        if (sql.contains("sqlite_master")) return "schema-meta";
        if (sql.contains("message_extension_nodes")) return "message metadata";
        if (sql.contains("chat__message") || mentionsTable(sql, "messages")) return "messages";
        if (sql.contains("chat_extension_nodes")) return "chat metadata";
        if (sql.contains("chat__") || mentionsTable(sql, "chats")) return "chats";
        if (sql.contains("character_extension_nodes")) return "character metadata";
        if (sql.contains("character__") || mentionsTable(sql, "characters")) return "characters";
        if (
            sql.contains("system__module_")
            || sql.contains("module_extension_nodes")
            || sql.contains("module_records")
            || mentionsTable(sql, "modules")
        ) return "modules";
        if (sql.contains("system__plugin_custom_storage") || sql.contains("plugin_custom_storage")) {
            return "plugin storage";
        }
        if (
            sql.contains("system__plugin_")
            || sql.contains("plugin_extension_nodes")
            || sql.contains("plugin_records")
            || sql.contains("plugin_scripts")
            || mentionsTable(sql, "plugins")
        ) return "plugins";
        if (sql.contains("system__bot_presets") || sql.contains("bot_presets")) return "presets";
        if (
            sql.contains("system__setting")
            || sql.contains("setting_extension_nodes")
            || sql.contains("system_settings")
            || mentionsTable(sql, "settings")
        ) return "settings";
        if (
            sql.contains("cold__")
            || sql.contains("cold_extension_nodes")
            || sql.contains("cold_archives")
        ) return "cold-storage";
        if (sql.contains("system__")) return "system";
        return "finalizing";
    }

    private void reportProgress(String id, int completed, String stage, boolean force) {
        if (!force && completed != 1 && completed % PROGRESS_STATEMENT_INTERVAL != 0) return;
        JSObject event = new JSObject();
        event.put("id", id);
        event.put("completed", completed);
        event.put("stage", stage);
        notifyListeners("restoreProgress", event);
    }

    private static String errorMessage(Throwable error) {
        Throwable current = error;
        while ((current instanceof ExecutionException) && current.getCause() != null) {
            current = current.getCause();
        }
        String message = current.getMessage();
        return message == null || message.trim().isEmpty()
            ? current.getClass().getSimpleName()
            : message;
    }

    private void closeDatabaseQuietly() {
        cancelQueryStreams();
        SQLiteDatabase current = db;
        db = null;
        databaseName = null;
        activeTransactionId = null;
        deferredReads.clear();
        if (current != null) {
            try {
                current.close();
            } catch (Exception ignored) {}
        }
    }

    private static void closeOutput(RestoreSession session) {
        try {
            synchronized (session.output) {
                session.output.close();
            }
        } catch (IOException ignored) {}
    }

    private static void closeInput(RestoreSession session) {
        try {
            session.input.close();
        } catch (IOException ignored) {}
    }

    /**
     * Cancels every active restore stream session, closes its pipes, and clears the session map
     * so blocked reader threads are released immediately.
     * 활성 상태인 모든 복원 스트림 세션을 취소하고 파이프를 닫은 뒤 세션 맵을 비워
     * 대기 중인 리더 스레드가 즉시 해제되도록 함.
     */
    private void cancelRestoreSessions() {
        for (RestoreSession session : restoreSessions.values()) {
            session.cancelled.set(true);
            closeInput(session);
            closeOutput(session);
        }
        restoreSessions.clear();
    }

    @Override
    protected void handleOnDestroy() {
        cancelQueryStreams();
        queryWatchdog.shutdownNow();
        cancelRestoreSessions();
        dbExecutor.execute(this::closeDatabaseQuietly);
        dbExecutor.shutdown();
        ioExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    private static final class SqlStatement {
        final String sql;
        final List<Object> bind;

        SqlStatement(String sql, List<Object> bind) {
            this.sql = sql;
            this.bind = bind;
        }
    }

    private static final class RestoreSession {
        final String id;
        final PipedInputStream input;
        final PipedOutputStream output;
        final CompletableFuture<Void> started = new CompletableFuture<>();
        final CompletableFuture<Integer> result = new CompletableFuture<>();
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        volatile String currentStage = "preparing";

        RestoreSession(String id) throws IOException {
            this.id = id;
            this.input = new PipedInputStream(PIPE_BUFFER_SIZE);
            this.output = new PipedOutputStream(input);
        }
    }
}
