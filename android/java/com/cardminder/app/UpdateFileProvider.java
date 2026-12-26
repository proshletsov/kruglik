package com.cardminder.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.List;

/**
 * Минимальный read-only FileProvider без AndroidX: отдаёт только
 * cacheDir/updates/Kruglik.apk по grantUriPermissions системному установщику.
 */
public class UpdateFileProvider extends ContentProvider {
    public static final String AUTHORITY = "com.cardminder.app.fileprovider";
    public static final String UPDATES_DIR = "updates";
    public static final String APK_NAME = "Kruglik.apk";

    @Override
    public boolean onCreate() {
        return true;
    }

    private static boolean isAllowedUri(Uri uri) {
        if (uri == null) return false;
        if (!AUTHORITY.equals(uri.getAuthority())) return false;
        List<String> segments = uri.getPathSegments();
        return segments != null
                && segments.size() == 2
                && UPDATES_DIR.equals(segments.get(0))
                && APK_NAME.equals(segments.get(1));
    }

    private File resolveFile(Uri uri) throws FileNotFoundException {
        if (!isAllowedUri(uri) || getContext() == null) {
            throw new FileNotFoundException("Недопустимый путь");
        }
        File base = new File(getContext().getCacheDir(), UPDATES_DIR);
        File file = new File(base, APK_NAME);
        try {
            String basePath = base.getCanonicalPath();
            String filePath = file.getCanonicalPath();
            if (!filePath.startsWith(basePath + File.separator)) {
                throw new FileNotFoundException("Недопустимый путь");
            }
        } catch (IOException err) {
            throw new FileNotFoundException("Недопустимый путь");
        }
        if (!file.isFile()) {
            throw new FileNotFoundException("APK не найден");
        }
        return file;
    }

    @Override
    public String getType(Uri uri) {
        return isAllowedUri(uri) ? "application/vnd.android.package-archive" : null;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (mode == null || !"r".equals(mode)) {
            throw new SecurityException("Только чтение");
        }
        File file = resolveFile(uri);
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(
            Uri uri,
            String[] projection,
            String selection,
            String[] selectionArgs,
            String sortOrder) {
        File file;
        try {
            file = resolveFile(uri);
        } catch (FileNotFoundException err) {
            return null;
        }
        String[] cols = projection == null
                ? new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}
                : projection;
        MatrixCursor cursor = new MatrixCursor(cols, 1);
        Object[] row = new Object[cols.length];
        for (int i = 0; i < cols.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) row[i] = APK_NAME;
            else if (OpenableColumns.SIZE.equals(cols[i])) row[i] = file.length();
            else row[i] = null;
        }
        cursor.addRow(row);
        return cursor;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("Только чтение");
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Только чтение");
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Только чтение");
    }
}
