import { z } from "zod";
import { decisionPayloadSchema } from "../experiments/verifyDecisionPacket.js";
import { decisionReadSchemas } from "../sdk/decisionReadSchemas.js";
import {
  comparisonUpload,
  comparisonReview,
} from "./decisionComparisonUpload.js";
import type { OpenApiOperation } from "./openapiTypes.js";

export function decisionReadComponents(): Record<
  string,
  Record<string, unknown>
> {
  const components: Record<string, Record<string, unknown>> = {};
  for (const [name, schema] of Object.entries({
    ...decisionReadSchemas,
    PacketPayload: decisionPayloadSchema,
    ComparisonUpload: comparisonUpload,
    ComparisonReview: comparisonReview,
  })) {
    const { $schema: _dialect, ...body } = z.toJSONSchema(schema, {
      override: ({ zodSchema, jsonSchema }) => {
        if (
          !(zodSchema instanceof z.ZodNullable) ||
          !Array.isArray(jsonSchema.anyOf)
        )
          return;
        const value = jsonSchema.anyOf.find((branch) => branch.type !== "null");
        if (!value || typeof value.type !== "string") return;
        delete jsonSchema.anyOf;
        Object.assign(jsonSchema, value, { type: [value.type, "null"] });
        if (value.const !== undefined) {
          delete jsonSchema.const;
          jsonSchema.enum = [value.const, null];
        }
      },
    });
    components["DecisionRead" + name] = body;
  }
  return components;
}
const string = { type: "string" };
const digest = { type: "string", pattern: "^[a-f0-9]{64}$" };
const query = (
  name: string,
  required: boolean,
  schema: Record<string, unknown>
) => ({ name, in: "query", required, schema });
const response = (description: string, schema: Record<string, unknown>) => ({
  description,
  content: { "application/json": { schema } },
});

export function decisionReadEndpoints(): Record<
  string,
  Record<string, OpenApiOperation>
> {
  const base = "/api/v1/decision-reads/";
  const operations: Record<string, Record<string, OpenApiOperation>> = {};
  function add(
    path: string,
    output: keyof typeof decisionReadSchemas,
    summary: string,
    parameters: Record<string, unknown>[],
    post = false
  ) {
    const error = response("Request refused or resource unavailable.", {
      $ref: "#/components/schemas/ProjectTraceError",
    });
    operations[base + path] = {
      [post ? "post" : "get"]: {
        summary,
        tags: ["Decision reads"],
        security: [{ sessionCookie: [] }],
        parameters,
        ...(post
          ? {
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["payload", "sha256", "signature"],
                      additionalProperties: false,
                      properties: {
                        payload: {
                          $ref: "#/components/schemas/DecisionReadPacketPayload",
                        },
                        sha256: digest,
                        signature: {
                          type: "string",
                          pattern: "^[A-Za-z0-9+/]{85}[AQgw]==$",
                        },
                      },
                    },
                  },
                },
              },
            }
          : {}),
        responses: {
          "200": response(summary, {
            $ref: "#/components/schemas/DecisionRead" + output,
          }),
          "400": error,
          "403": error,
          "405": error,
          "503": error,
          ...(post
            ? { "413": error, "415": error, "422": error }
            : { "404": error }),
        },
      },
    };
  }
  add(
    "dataset-revision",
    "DatasetRevision",
    "Read a workspace dataset revision manifest as its workspace owner.",
    [query("dataset", true, string), query("revision", false, digest)]
  );
  add(
    "annotations",
    "AnnotationInbox",
    "List the current human's pending assignments.",
    [query("after", false, digest)]
  );
  add(
    "annotation",
    "Annotation",
    "Read metadata of your own active assignment.",
    [query("case", true, digest)]
  );
  add(
    "packet",
    "PacketResult",
    "Replay a signed historical gate and return the paired comparison, as workspace owner.",
    ["Origin", "x-amc-native-intent", "x-amc-native-csrf"].map((name) => ({
      name,
      in: "header",
      required: true,
      schema: string,
    })),
    true
  );
  const packetPost = operations[base + "packet"]!.post!;
  operations[base + "comparison"] = {
    post: {
      ...packetPost,
      summary:
        "Compare a declared multi-arm manifest and its signed local packets as the current workspace owner.",
      description:
        "Upload UTF-8 file contents within an 8 MiB request. The current workspace artifact key verifies each decision and historical report. Null manifest attempts remain unavailable.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              $ref: "#/components/schemas/DecisionReadComparisonUpload",
            },
          },
        },
      },
      responses: {
        ...packetPost.responses,
        "200": response(
          "Verified offline report and signed session references.",
          { $ref: "#/components/schemas/DecisionReadComparisonReview" }
        ),
      },
    },
  };
  return operations;
}
