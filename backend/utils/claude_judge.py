#
# import instructor
# from anthropic import Anthropic
# from pydantic import BaseModel
#
# from deepeval.models import DeepEvalBaseLLM
#
#
# class ClaudeJudge(DeepEvalBaseLLM):
#
#     def __init__(self):
#         self.client = Anthropic()
#
#     def load_model(self):
#         return self.client
#
#     def generate(
#         self,
#         prompt: str,
#         schema: BaseModel | None = None
#     ):
#
#         client = self.load_model()
#
#         if schema is None:
#             response = client.messages.create(
#                 model="claude-sonnet-4-6",
#                 max_tokens=1024,
#                 messages=[
#                     {
#                         "role": "user",
#                         "content": prompt
#                     }
#                 ]
#             )
#
#             return response.content[0].text
#
#         instructor_client = instructor.from_anthropic(client)
#
#         response = instructor_client.messages.create(
#             model="claude-sonnet-4-6",
#             max_tokens=1024,
#             messages=[
#                 {
#                     "role": "user",
#                     "content": prompt
#                 }
#             ],
#             response_model=schema
#         )
#
#         return response
#
#     async def a_generate(
#         self,
#         prompt: str,
#         schema: BaseModel | None = None
#     ):
#         return self.generate(prompt, schema)
#
#     def get_model_name(self):
#         return "Claude Sonnet 4.6 Judge"

from anthropic import Anthropic
from deepeval.models import DeepEvalBaseLLM


class ClaudeJudge(DeepEvalBaseLLM):

    def __init__(self):
        self.client = Anthropic()

    def load_model(self):
        return self.client

    def generate(self, prompt: str):

        client = self.load_model()

        response = client.messages.create(
            model="claude-sonnet-4-6",
            max_tokens=1024,
            messages=[
                {
                    "role": "user",
                    "content": prompt
                }
            ]
        )

        return response.content[0].text

    async def a_generate(self, prompt: str):
        return self.generate(prompt)

    def get_model_name(self):
        return "Claude Sonnet 4.6 Judge"

