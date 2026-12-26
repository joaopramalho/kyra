-- Lets the owner take a person with calls or appointments off the lead list.
-- Their history stays, and they come back if they get in touch again.
ALTER TABLE public.lead_outcomes DROP CONSTRAINT lead_outcomes_outcome_check;
ALTER TABLE public.lead_outcomes ADD CONSTRAINT lead_outcomes_outcome_check CHECK (outcome IN ('won', 'lost', 'removed'));
