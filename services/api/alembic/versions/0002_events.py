"""first-party funnel events

Revision ID: 0002_events
Revises: 0001_initial
"""
from alembic import op
import sqlalchemy as sa

revision = "0002_events"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "events",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("name", sa.String(), nullable=False, index=True),
        sa.Column("job_id", sa.String(), nullable=True, index=True),
        sa.Column("ref", sa.String(), nullable=True, index=True),
        sa.Column("meta", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), index=True),
    )


def downgrade() -> None:
    op.drop_table("events")
