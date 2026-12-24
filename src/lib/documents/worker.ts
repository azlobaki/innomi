/**
 * Runs the document code on a thread of its own, so the page stays responsive
 * while a big workbook is read. It holds nothing between two requests: the page
 * sends the file along each time.
 */
import { DocumentError, detectKind, inspectDocument, processDocument } from "./index.ts";
import type { Reply, Request } from "./protocol.ts";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage(message: Reply, transfer?: Transferable[]): void;
};

scope.onmessage = ({ data: request }) => {
  try {
    if (request.type === "open") {
      const kind = detectKind(request.name, request.bytes);
      scope.postMessage({ id: request.id, value: { kind, findings: inspectDocument(kind, request.bytes) } });
    } else {
      const { kind, bytes, name, rules, options, placeholders, restoring } = request;
      const result = processDocument(kind, bytes, name, rules, options, placeholders, { restoring });
      scope.postMessage({ id: request.id, value: result }, [result.bytes.buffer as ArrayBuffer]);
    }
  } catch (error) {
    scope.postMessage({ id: request.id, error: error instanceof DocumentError ? error.code : "failed" });
  }
};
