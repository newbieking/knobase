package com.knobase.business;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BiConsumer;
import java.util.stream.Stream;

import static com.knobase.business.ApiModels.*;

@Component
public class AiClient {
    private final HttpClient client;
    private final ObjectMapper json;
    private final String baseUrl;
    private final Duration timeout;

    public AiClient(ObjectMapper json, @Value("${knobase.ai.base-url}") String baseUrl,
                    @Value("${knobase.ai.timeout-seconds:90}") long seconds) {
        this.json = json;
        this.baseUrl = baseUrl.replaceAll("/+$", "");
        this.timeout = Duration.ofSeconds(seconds);
        this.client = HttpClient.newBuilder()
                .version(HttpClient.Version.HTTP_1_1)
                .connectTimeout(Duration.ofSeconds(5))
                .build();
    }

    public record Answer(String answer, List<Citation> citations, double elapsed, String model, String mode,
                         String outcome, String refusalReason, JsonNode usage, RetrievalTrace trace) {}
    public record AiHealth(boolean up, String mode, String index, long chunks) {
        public static AiHealth down() { return new AiHealth(false, "local", "unavailable", 0); }
    }

    public String parse(String name, byte[] bytes) {
        JsonNode node = post("/internal/parse", Map.of("name", name, "data", Base64.getEncoder().encodeToString(bytes)));
        String text = text(node, "text");
        if (text.isBlank()) throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, "文档未提取到可检索文本，请检查文件内容或使用带文字层的 PDF");
        return text;
    }

    public int countChunks(String content, int chunkSize) {
        JsonNode node = post("/internal/chunk", Map.of("content", content, "chunkSize", chunkSize));
        if (!node.path("chunkCount").isInt() || node.path("chunkCount").asInt() < 0) throw invalidResponse();
        return node.path("chunkCount").asInt();
    }

    /** Discards the cached segmentation and vectors of one document; failures are ignored on purpose. */
    public void purgeIndex(String documentId) {
        try {
            post("/internal/index/purge", Map.of("documentId", documentId));
        } catch (RuntimeException ignored) {
            // Cache rows are keyed by content hash, so a document that is gone can never be retrieved again.
        }
    }

    public Answer query(String question, List<Document> documents, List<Message> history, Settings settings) {
        Map<String, Object> request = buildQueryPayload(question, documents, history, settings);
        Map<String, Document> allowed = new HashMap<>();
        documents.forEach(doc -> allowed.put(doc.id(), doc));
        JsonNode node = post("/internal/query", request);
        return parseAnswer(node, allowed);
    }

    public Answer queryStream(String question, List<Document> documents, List<Message> history, Settings settings,
                              BiConsumer<String, JsonNode> onEvent) {
        Map<String, Object> payload = buildQueryPayload(question, documents, history, settings);
        Map<String, Document> allowed = new HashMap<>();
        documents.forEach(doc -> allowed.put(doc.id(), doc));
        try {
            var request = HttpRequest.newBuilder(URI.create(baseUrl + "/internal/query/stream")).timeout(timeout)
                    .header("Content-Type", "application/json; charset=utf-8")
                    .header("Accept", "text/event-stream")
                    .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(payload), StandardCharsets.UTF_8)).build();
            var response = client.send(request, HttpResponse.BodyHandlers.ofLines());
            if (response.statusCode() < 200 || response.statusCode() >= 300) {
                throw new ApiException(response.statusCode() == 400 || response.statusCode() == 422
                        ? HttpStatus.UNPROCESSABLE_ENTITY : HttpStatus.BAD_GATEWAY,
                        "AI 服务流式请求失败（HTTP " + response.statusCode() + "）");
            }
            String currentEvent = null;
            StringBuilder data = new StringBuilder();
            Answer finalAnswer = null;
            try (Stream<String> lines = response.body()) {
                for (var it = lines.iterator(); it.hasNext(); ) {
                    String line = it.next();
                    if (line.isEmpty()) {
                        if (currentEvent != null && !data.isEmpty()) {
                            JsonNode node = json.readTree(data.toString());
                            if (currentEvent.equals("error")) {
                                String msg = node.path("message").asText("AI 服务流式响应失败");
                                throw new ApiException(HttpStatus.BAD_GATEWAY, msg);
                            } else if (currentEvent.equals("done")) {
                                finalAnswer = parseAnswer(node, allowed);
                                break;
                            } else if (currentEvent.equals("meta") || currentEvent.equals("delta")) {
                                onEvent.accept(currentEvent, node);
                            }
                        }
                        currentEvent = null;
                        data.setLength(0);
                    } else if (line.startsWith("event:")) {
                        currentEvent = line.substring(6).strip();
                    } else if (line.startsWith("data:")) {
                        if (!data.isEmpty()) data.append('\n');
                        data.append(line.substring(5).stripLeading());
                    }
                }
            }
            if (finalAnswer == null) throw invalidResponse();
            return finalAnswer;
        } catch (ApiException e) {
            throw e;
        } catch (HttpTimeoutException e) {
            throw new ApiException(HttpStatus.GATEWAY_TIMEOUT, "AI 服务响应超时，请稍后重试");
        } catch (IOException e) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "AI 解析与检索服务不可用，请启动 127.0.0.1:9001 上的 Python 服务后重试");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "AI 服务请求已中断，请重试");
        }
    }

    private Map<String, Object> buildQueryPayload(String question, List<Document> documents, List<Message> history, Settings settings) {
        List<Map<String, String>> sources = documents.stream().map(doc -> Map.of(
                "id", doc.id(), "name", doc.name(), "content", doc.content(), "kbId", doc.kbId())).toList();
        List<Map<String, String>> messages = history.stream().map(message -> Map.of(
                "role", message.role(), "content", message.content())).toList();
        Map<String, Object> request = new HashMap<>();
        request.put("question", question);
        request.put("documents", sources);
        request.put("history", messages);
        // Server-owned workspace settings are authoritative, not request model/documents/ACL.
        request.put("model", settings.model());
        // Python rejects topK > 20; legacy stored settings may still hold larger values.
        request.put("topK", Math.max(1, Math.min(settings.topK(), 20)));
        request.put("temperature", settings.temperature());
        request.put("hybridSearch", settings.hybridSearch());
        request.put("reranking", settings.reranking());
        request.put("chunkSize", settings.chunkSize());
        return request;
    }

    private Answer parseAnswer(JsonNode node, Map<String, Document> allowed) {
        String answer = text(node, "answer");
        String model = text(node, "model");
        String mode = mode(node);
        if (answer.isBlank() || model.isBlank() || !node.path("citations").isArray()
                || !node.path("elapsed").isNumber() || !Double.isFinite(node.path("elapsed").asDouble())
                || node.path("elapsed").asDouble() < 0) throw invalidResponse();
        List<Citation> citations = new ArrayList<>();
        for (JsonNode cite : node.path("citations")) {
            String docId = text(cite, "documentId");
            if (!allowed.containsKey(docId) || !cite.path("page").canConvertToInt() || cite.path("page").asInt() < 1
                    || !cite.path("score").isNumber() || !Double.isFinite(cite.path("score").asDouble())) throw invalidResponse();
            citations.add(new Citation(text(cite, "id"), docId, allowed.get(docId).name(), cite.path("page").asInt(),
                    text(cite, "excerpt"), cite.path("score").asDouble()));
        }
        String outcome = text(node, "outcome");
        if (!outcome.equals("answer") && !outcome.equals("refusal")) throw invalidResponse();
        String refusalReason = null;
        JsonNode reasonNode = node.path("refusalReason");
        if (outcome.equals("refusal")) {
            if (!reasonNode.isTextual()) throw invalidResponse();
            refusalReason = reasonNode.asText();
            if (!refusalReason.equals("evidence_insufficient") && !refusalReason.equals("out_of_scope")) throw invalidResponse();
        } else if (!reasonNode.isNull() && !reasonNode.isMissingNode()) {
            throw invalidResponse();
        }
        JsonNode usage = node.path("usage").isObject() ? node.path("usage") : null;
        RetrievalTrace trace = parseTrace(node.path("trace"), allowed);
        return new Answer(answer, citations, node.path("elapsed").asDouble(), model, mode, outcome, refusalReason, usage, trace);
    }

    private List<ChannelHit> parseHits(JsonNode array, Map<String, Document> allowed) {
        if (!array.isArray()) return List.of();
        List<ChannelHit> hits = new ArrayList<>();
        for (JsonNode hit : array) {
            String docId = text(hit, "documentId");
            if (!allowed.containsKey(docId) || !hit.path("page").canConvertToInt() || hit.path("page").asInt() < 1
                    || !hit.path("score").isNumber() || !Double.isFinite(hit.path("score").asDouble())) continue;
            hits.add(new ChannelHit(docId, allowed.get(docId).name(), hit.path("page").asInt(), hit.path("score").asDouble()));
        }
        return hits;
    }

    private List<RerankShift> parseShifts(JsonNode array, Map<String, Document> allowed) {
        if (!array.isArray()) return List.of();
        List<RerankShift> shifts = new ArrayList<>();
        for (JsonNode shift : array) {
            String docId = text(shift, "documentId");
            if (!allowed.containsKey(docId) || !shift.path("page").canConvertToInt() || shift.path("page").asInt() < 1) continue;
            shifts.add(new RerankShift(docId, allowed.get(docId).name(), shift.path("page").asInt(),
                    shift.path("localRank").asInt(0), shift.path("finalRank").asInt(0),
                    shift.path("localScore").asDouble(0), shift.path("finalScore").asDouble(0)));
        }
        return shifts;
    }

    private List<String> parseStrings(JsonNode array) {
        if (!array.isArray()) return List.of();
        List<String> values = new ArrayList<>();
        for (JsonNode item : array) {
            if (item.isTextual()) values.add(item.asText());
        }
        return values;
    }

    private RetrievalTrace parseTrace(JsonNode node, Map<String, Document> allowed) {
        if (!node.isObject() || !node.path("candidates").isArray()) return null;
        List<TraceCandidate> candidates = new ArrayList<>();
        for (JsonNode cand : node.path("candidates")) {
            String docId = text(cand, "documentId");
            if (!allowed.containsKey(docId) || !cand.path("page").canConvertToInt() || cand.path("page").asInt() < 1
                    || !cand.path("score").isNumber() || !Double.isFinite(cand.path("score").asDouble())) continue;
            candidates.add(new TraceCandidate(text(cand, "id"), docId, allowed.get(docId).name(),
                    cand.path("page").asInt(), text(cand, "excerpt"), cand.path("score").asDouble(),
                    cand.path("cited").asBoolean(false)));
        }
        String rerankDetail = node.path("rerankDetail").isTextual() ? node.path("rerankDetail").asText() : null;
        String refusalReason = node.path("refusalReason").isTextual() ? node.path("refusalReason").asText() : null;
        JsonNode traceUsage = node.path("usage").isObject() ? node.path("usage") : null;
        String rewriteStatus = node.path("rewriteStatus").isTextual() ? node.path("rewriteStatus").asText() : "skipped_no_history";
        String rewrittenQuery = node.path("rewrittenQuery").isTextual() ? node.path("rewrittenQuery").asText() : null;
        Integer rewriteMs = node.path("rewriteMs").isInt() ? node.path("rewriteMs").asInt() : 0;
        String rewriteDetail = node.path("rewriteDetail").isTextual() ? node.path("rewriteDetail").asText() : null;
        return new RetrievalTrace(
                node.path("documentCount").asInt(0),
                node.path("chunkCount").asInt(0),
                node.path("hybridSearch").asBoolean(false),
                node.path("semanticRoute").asText("lsi"),
                node.path("rerankStatus").asText("local"),
                rerankDetail,
                node.path("retrievalMs").asInt(0),
                node.path("rerankMs").asInt(0),
                node.path("llmMs").asInt(0),
                node.path("candidateCount").asInt(candidates.size()),
                node.path("citedCount").asInt((int) candidates.stream().filter(TraceCandidate::cited).count()),
                candidates,
                parseStrings(node.path("queryTokens")),
                parseHits(node.path("bm25Top"), allowed),
                parseHits(node.path("tfidfTop"), allowed),
                parseHits(node.path("denseTop"), allowed),
                parseShifts(node.path("rerankShifts"), allowed),
                node.path("dedupDropped").asInt(0),
                node.path("budgetDropped").asInt(0),
                node.path("outcome").asText("answer"),
                refusalReason,
                traceUsage,
                rewriteStatus,
                rewrittenQuery,
                rewriteMs,
                rewriteDetail);
    }

    public AiHealth health() {
        try {
            var request = HttpRequest.newBuilder(URI.create(baseUrl + "/health")).timeout(Duration.ofSeconds(3)).GET().build();
            var response = client.send(request, HttpResponse.BodyHandlers.ofString(java.nio.charset.StandardCharsets.UTF_8));
            if (response.statusCode() < 200 || response.statusCode() >= 300) return AiHealth.down();
            JsonNode body = json.readTree(response.body());
            String mode = mode(body);
            String status = body.path("status").asText("up");
            boolean up = status.equals("up") || status.equals("ok") || status.equals("healthy");
            if (!up) return AiHealth.down();
            return new AiHealth(true, mode, body.path("index").asText("unavailable"),
                    body.path("indexedChunks").asLong(0));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return AiHealth.down();
        } catch (Exception e) {
            return AiHealth.down();
        }
    }

    private JsonNode post(String path, Object payload) {
        try {
            var request = HttpRequest.newBuilder(URI.create(baseUrl + path)).timeout(timeout)
                    .header("Content-Type", "application/json; charset=utf-8")
                    .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(payload), java.nio.charset.StandardCharsets.UTF_8)).build();
            var response = client.send(request, HttpResponse.BodyHandlers.ofString(java.nio.charset.StandardCharsets.UTF_8));
            if (response.statusCode() < 200 || response.statusCode() >= 300) {
                String message = "AI 服务处理失败（HTTP " + response.statusCode() + "）";
                try {
                    JsonNode body = json.readTree(response.body());
                    JsonNode detail = body.has("message") ? body.path("message") : body.path("detail");
                    if (detail.isTextual() && !detail.asText().isBlank())
                        message += "：" + detail.asText().substring(0, Math.min(300, detail.asText().length()));
                } catch (Exception ignored) { /* Never return a raw upstream HTML error page. */ }
                throw new ApiException(response.statusCode() == 400 || response.statusCode() == 422
                        ? HttpStatus.UNPROCESSABLE_ENTITY : HttpStatus.BAD_GATEWAY, message);
            }
            try {
                JsonNode result = json.readTree(response.body());
                if (result == null || !result.isObject()) throw invalidResponse();
                return result;
            } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
                throw invalidResponse();
            }
        } catch (HttpTimeoutException e) {
            throw new ApiException(HttpStatus.GATEWAY_TIMEOUT, "AI 服务响应超时，请稍后重试");
        } catch (IOException e) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "AI 解析与检索服务不可用，请启动 127.0.0.1:9001 上的 Python 服务后重试");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "AI 服务请求已中断，请重试");
        }
    }

    private String text(JsonNode node, String field) {
        if (node == null || !node.path(field).isTextual()) throw invalidResponse();
        return node.path(field).asText();
    }

    private String mode(JsonNode node) {
        String value = text(node, "mode");
        if (!value.equals("local") && !value.equals("connected")) throw invalidResponse();
        return value;
    }

    private ApiException invalidResponse() {
        return new ApiException(HttpStatus.BAD_GATEWAY, "AI 服务返回的数据格式无效，请检查解析与检索服务版本");
    }
}
