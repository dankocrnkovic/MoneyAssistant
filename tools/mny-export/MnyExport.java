import com.healthmarketscience.jackcess.*;
import com.healthmarketscience.jackcess.crypt.CryptCodecProvider;

import java.io.*;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.LocalDateTime;
import java.util.*;

/**
 * Dumps every table of a Microsoft Money (.mny / MSISAM) file to JSON Lines.
 *
 * Usage: MnyExport <file.mny> <outDir>
 * Password (if the file has one) is read from the MNY_PASSWORD environment variable.
 *
 * Output: <outDir>/schema.json  (tables + columns + types)
 *         <outDir>/<TABLE>.jsonl (one JSON object per row)
 * The .mny file is opened read-only.
 */
public class MnyExport {

    public static void main(String[] args) throws Exception {
        if (args.length < 2) {
            System.err.println("Usage: MnyExport <file.mny> <outDir>");
            System.exit(2);
        }
        File in = new File(args[0]);
        Path out = Paths.get(args[1]);
        Files.createDirectories(out);
        String pwd = System.getenv("MNY_PASSWORD");

        try (Database db = new DatabaseBuilder(in)
                .setReadOnly(true)
                .setCodecProvider(new CryptCodecProvider(pwd))
                .open()) {

            System.out.println("Format: " + db.getFileFormat());
            StringBuilder schema = new StringBuilder("{\n");
            boolean firstTable = true;
            Set<String> names = new TreeSet<>(db.getTableNames());
            for (String name : names) {
                // The name becomes a file name: one that would lead out of the output folder is refused.
                if (!plainName(name)) throw new IOException("Unsupported table name: " + name);
                Table t = db.getTable(name);
                if (!firstTable) schema.append(",\n");
                firstTable = false;
                schema.append("  ").append(q(name)).append(": [");
                boolean firstCol = true;
                for (Column c : t.getColumns()) {
                    if (!firstCol) schema.append(", ");
                    firstCol = false;
                    schema.append("{\"name\":").append(q(c.getName()))
                          .append(",\"type\":").append(q(c.getType().name()))
                          .append(",\"len\":").append(c.getLength()).append("}");
                }
                schema.append("]");

                int n = 0;
                try (Writer w = Files.newBufferedWriter(out.resolve(name + ".jsonl"), StandardCharsets.UTF_8)) {
                    for (Row r : t) {
                        w.write(rowJson(t, r));
                        w.write('\n');
                        n++;
                    }
                }
                System.out.printf("%-24s %8d rows%n", name, n);
            }
            schema.append("\n}\n");
            Files.writeString(out.resolve("schema.json"), schema.toString(), StandardCharsets.UTF_8);
        }
    }

    static boolean plainName(String name) {
        return !name.isEmpty() && !name.equals(".") && !name.equals("..")
            && name.chars().noneMatch(c -> c < 0x20 || c == '/' || c == '\\' || c == ':');
    }

    static String rowJson(Table t, Row r) {
        StringBuilder sb = new StringBuilder("{");
        boolean first = true;
        for (Column c : t.getColumns()) {
            if (!first) sb.append(',');
            first = false;
            sb.append(q(c.getName())).append(':').append(val(r.get(c.getName())));
        }
        return sb.append('}').toString();
    }

    static String val(Object v) {
        if (v == null) return "null";
        if (v instanceof BigDecimal) return ((BigDecimal) v).toPlainString();
        if (v instanceof Double || v instanceof Float) {
            double d = ((Number) v).doubleValue();
            return (Double.isNaN(d) || Double.isInfinite(d)) ? "null" : v.toString();
        }
        if (v instanceof Number || v instanceof Boolean) return v.toString();
        if (v instanceof LocalDateTime) return q(v.toString());
        if (v instanceof byte[]) return "{\"$b64\":" + q(Base64.getEncoder().encodeToString((byte[]) v)) + "}";
        return q(v.toString());
    }

    static String q(String s) {
        StringBuilder sb = new StringBuilder(s.length() + 2).append('"');
        for (char ch : s.toCharArray()) {
            switch (ch) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (ch < 0x20) sb.append(String.format("\\u%04x", (int) ch));
                    else sb.append(ch);
            }
        }
        return sb.append('"').toString();
    }
}
