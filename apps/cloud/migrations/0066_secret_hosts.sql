-- A pi dork sends a value only to the hosts tied to it (docs/vault.md): the hosts each value may go to (a JSON array, each host with its
-- subdomains; null: no limit, for an agent that runs commands itself), and the hosts a pi dork's input request named.
alter table runtime_input_values add column hosts text;
alter table runtime_input_requests add column hosts text;
