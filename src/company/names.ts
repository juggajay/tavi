// Names the company line's script and a person's Tavi both use. Nothing is imported here: the script (hub/cli.ts) must be
// able to load this without opening any Tavi's data.
/** Where this person's key for the line is kept (src/store/secrets.ts): written once by tavi-company add, read only by the client. */
export const SECRET_NAME = "company.secret";
