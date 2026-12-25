/** Common endpoint shape shared by Studio's modular OpenAPI descriptions. */
export interface OpenApiOperation {
  summary?: string;
  deprecated?: boolean;
  "x-amc-roles"?: string[];
  "x-amc-host-admin"?: boolean;
  description?: string;
  tags?: string[];
  servers?: Array<{ url: string }>;
  security?: Array<Record<string, unknown[]>>;
  parameters?: Array<Record<string, unknown>>;
  requestBody?: Record<string, unknown>;
  responses?: Record<string, unknown>;
}
