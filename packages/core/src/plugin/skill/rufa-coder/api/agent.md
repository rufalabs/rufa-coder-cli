# agent

## GET /api/agent

Retrieve currently registered agents.

Returns: `{ location: Location.PublicRef; data: Agent.Info[] }`

## GET /api/agent/{agentID}

Retrieve a single currently registered agent.

Returns: `{ location: Location.PublicRef; data: Agent.Info }`

## Types

- `Agent.Info`: `{ id, name, model, suggested, request, system, instructions, description, mode, hidden, color, steps, permissions, project }`
- `Location.PublicRef`: `{ directory: string }`
