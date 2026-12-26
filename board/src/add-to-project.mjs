import { ORG, REPOSITORIES } from './table.mjs';

const PROJECT = `query($owner: String!, $number: Int!) {
  organization(login: $owner) { projectV2(number: $number) { id } }
}`;

const ADD = `mutation($project: ID!, $content: ID!) {
  addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } }
}`;

// Adding an issue that the project already holds changes nothing.
export async function addToProject(graphql, name, issue) {
  const number = REPOSITORIES[name].add;
  const data = await graphql(PROJECT, { owner: ORG, number });
  await graphql(ADD, { project: data.organization.projectV2.id, content: issue.node_id });
  console.log(`${name}#${issue.number}: added to project ${number}`);
}
