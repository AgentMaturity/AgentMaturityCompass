import { z } from "zod";
import { coordinatedTrialRequest } from "./trialCoordination.js";
import type { OpenApiOperation } from "./openapiTypes.js";

export function experimentRunEndpoints(): Record<
  string,
  Record<string, OpenApiOperation>
> {
  const { $schema: _dialect, ...coordinated } = z.toJSONSchema(
    coordinatedTrialRequest
  );
  return {
    "/experiments/{experimentId}/run": {
      post: {
        summary: "Run an experiment on its workspace's Studio server.",
        "x-amc-roles": ["OWNER", "OPERATOR"],
        description:
          "With executeTrials.resumeKey, named local owners and operators submit the same signed trial plan to one coordinator. Send Origin, x-amc-native-intent and the session's x-amc-native-csrf. Legacy window runs and unkeyed native runs retain their existing role checks.",
        tags: ["Experiments"],
        security: [{ sessionCookie: [] }, { adminToken: [] }],
        parameters: [
          {
            name: "experimentId",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
          ...["Origin", "x-amc-native-intent", "x-amc-native-csrf"].map(
            (name) => ({
              name,
              in: "header",
              required: false,
              schema: { type: "string" },
              description: "Required for coordinated trial runs.",
            })
          ),
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                not: { required: ["resumeKey"] },
                oneOf: [
                  coordinated,
                  {
                    type: "object",
                    required: ["candidateWindow"],
                    properties: { candidateWindow: { type: "string" } },
                    not: { required: ["executeTrials"] },
                  },
                  {
                    type: "object",
                    required: ["executeTrials"],
                    properties: {
                      executeTrials: {
                        type: "object",
                        required: ["providerId"],
                        not: { required: ["resumeKey"] },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Original signed run and optional budget receipt.",
          },
          "400": { description: "Invalid request or inadmissible experiment." },
          "403": {
            description: "Current session, role or same-origin proof refused.",
          },
          "409": {
            description:
              "Busy coordinator, conflicting inputs, unresolved dispatch or unrepeatable tool lease.",
          },
          "503": { description: "Trial evidence or publication unavailable." },
        },
      },
    },
  };
}
