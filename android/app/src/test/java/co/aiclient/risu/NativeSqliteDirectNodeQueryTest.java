package co.aiclient.risu;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class NativeSqliteDirectNodeQueryTest {
    @Test
    public void findsOversizedRowValueTablesWithQuotedAndUnquotedIdentifiers() {
        assertArrayEquals(
            new String[] { "system__plugin_values", "plugin_id" },
            NativeSqlitePlugin.findOversizedRowValueTable(
                "select \"plugin_id\" as \"setting_key\", \"node_id\" from \"system__plugin_values\" where \"plugin_id\" in (?) order by \"plugin_id\" asc, \"node_id\" asc"
            )
        );
        assertArrayEquals(
            new String[] { "system__setting_values", "setting_key" },
            NativeSqlitePlugin.findOversizedRowValueTable(
                "SELECT * FROM system__setting_values WHERE setting_key IN (?) ORDER BY setting_key ASC, node_id ASC"
            )
        );
        assertArrayEquals(
            new String[] { "system__module_values", "module_id" },
            NativeSqlitePlugin.findOversizedRowValueTable(
                "select \"module_id\" as \"setting_key\", \"node_id\" from \"system__module_values\" where \"module_id\" = ?"
            )
        );
        assertNull(
            NativeSqlitePlugin.findOversizedRowValueTable("SELECT * FROM system__plugin_records")
        );
    }

    @Test
    public void buildsSingleRowPrimaryKeySelectPreservingSettingKeyAlias() {
        String[] columns = {
            "setting_key",
            "node_id",
            "parent_node_id",
            "member_key",
            "value_type",
            "text_value",
        };
        assertEquals(
            "setting_key",
            NativeSqlitePlugin.findOwnerColumnInResult("plugin_id", columns)
        );
        assertEquals(
            "SELECT \"plugin_id\" AS \"setting_key\", \"node_id\", \"parent_node_id\", \"member_key\", \"value_type\", \"text_value\" FROM \"system__plugin_values\" WHERE \"plugin_id\" = ? AND \"node_id\" = ?",
            NativeSqlitePlugin.buildSingleRowPrimaryKeySelect("system__plugin_values", "plugin_id", columns)
        );
    }

    @Test
    public void returnsNullOwnerWhenNodeIdIsMissing() {
        assertNull(
            NativeSqlitePlugin.findOwnerColumnInResult("plugin_id", new String[] { "setting_key", "text_value" })
        );
    }
}
