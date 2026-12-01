import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { api, apiErrorMessage } from '@/lib/api';
import { endpoints } from '@/lib/endpoints';
import { DocxViewer, SheetPreviewDoc, XlsxViewer, type PreviewDoc } from '@/pages/quote-import';

/**
 * Xem file gốc của báo giá trong cửa sổ trình duyệt riêng (không phải modal),
 * để kéo sang màn hình khác và đối chiếu song song với form nhập.
 */
export default function QuoteOriginalPage() {
  const { fileHash = '' } = useParams();
  const [search] = useSearchParams();
  const name = search.get('name') ?? '';

  const isPdf = /\.pdf$/i.test(name);
  const isDocx = /\.docx?$/i.test(name);
  const isXlsx = /\.xlsx?$/i.test(name);
  const isLegacy = /\.(doc|xls)$/i.test(name);

  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [sheet, setSheet] = useState<PreviewDoc | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!fileHash) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    document.title = name ? `File gốc — ${name}` : 'File gốc';
    (async () => {
      try {
        if (isPdf) {
          const res = await api.get(endpoints.quotes.file(fileHash), { responseType: 'blob' });
          if (cancelled) return;
          objectUrl = URL.createObjectURL(res.data as Blob);
          setPdfUrl(objectUrl);
          return;
        }
        if (isDocx || isXlsx) {
          // .doc/.xls cũ được API chuyển sang .docx/.xlsx qua /quotes/view
          const url = isLegacy ? endpoints.quotes.view(fileHash) : endpoints.quotes.file(fileHash);
          try {
            const res = await api.get(url, { responseType: 'blob' });
            if (!cancelled) setBlob(res.data as Blob);
            return;
          } catch (e) {
            if (!isLegacy) throw e;
            // Chuyển đổi lỗi: lùi về bản xem dựng từ dữ liệu thô của parser
          }
        }
        const res = await api.get(endpoints.quotes.preview(fileHash));
        if (!cancelled) setSheet(res.data as PreviewDoc);
      } catch (e) {
        if (!cancelled) setError(apiErrorMessage(e));
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [fileHash, name, isPdf, isDocx, isXlsx, isLegacy]);

  const loading = !pdfUrl && !blob && !sheet && !error;

  return (
    <div className="flex h-screen flex-col bg-background">
      <div className="truncate border-b px-3 py-2 text-sm font-medium">File gốc — {name || fileHash}</div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        {error && <p className="p-2 text-sm text-destructive">{error}</p>}
        {loading && (
          <p className="flex items-center gap-2 p-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Đang tải file…
          </p>
        )}
        {pdfUrl && (
          <iframe src={pdfUrl} title={`Xem trước ${name}`} className="h-full w-full rounded-lg border bg-white" />
        )}
        {sheet && <SheetPreviewDoc doc={sheet} className="max-h-none" />}
        {blob && isDocx && <DocxViewer blob={blob} className="max-h-none" />}
        {blob && isXlsx && <XlsxViewer blob={blob} className="h-[calc(100vh-4rem)]" />}
      </div>
    </div>
  );
}
